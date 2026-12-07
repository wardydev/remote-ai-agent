import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { resolveCodexExecutable } from './codex-usage.js';
import { analysisEnvironment } from './codex-execution.js';
import { NativeProcessInspector, sameProcess, descendants } from './processes.js';
import type { ProcessIdentity } from './ledger.js';

/** Only allowlisted classifications leave the RPC boundary; raw messages may contain secrets. */
export class CodexRpcError extends Error {
  constructor(readonly method:string,readonly rpcCode:number|null,readonly reason:string){
    super(rpcCode===-32601?'CODEX_RPC_UNSUPPORTED':rpcCode===-32602?'CODEX_RPC_INVALID_PARAMS':reason==='THREAD_NOT_FOUND'?'CODEX_THREAD_NOT_FOUND':'CODEX_RPC_FAILED');
  }
}
export function rpcError(method:string,error:unknown):CodexRpcError {
  const value=error as {code?:unknown;message?:unknown};
  const text=typeof value?.message==='string'?value.message.toLowerCase():'';
  const reason=/thread.*(?:not found|does not exist|unknown)|(?:not found|unknown).*thread/.test(text)?'THREAD_NOT_FOUND'
    :/auth|unauthorized|sign.?in|log.?in|token.*expired/.test(text)?'AUTHENTICATION'
    :/rate.?limit|quota|usage.?limit/.test(text)?'RATE_LIMIT'
    :/sandbox|policy|permission|denied/.test(text)?'POLICY_OR_PERMISSION'
    :/model.*(?:not found|unavailable|unsupported)/.test(text)?'MODEL_UNAVAILABLE'
    :/network|connect|tls|timeout/.test(text)?'NETWORK'
    :'UNCLASSIFIED';
  return new CodexRpcError(method,typeof value?.code==='number'&&Number.isSafeInteger(value.code)?value.code:null,reason);
}

export interface NativeRpc {
  start(): Promise<void>;
  call(method: string, params?: unknown): Promise<any>;
  answer(id: string | number, result: unknown): void;
  close(): Promise<void>;
}
const methods = new Set(['thread/start','thread/resume','turn/start','turn/interrupt','process/spawn','process/writeStdin','process/resizePty','process/kill']);

/** Separate from the existing read-only/auth clients. Never exposes a TCP port. */
export class MiniRpc implements NativeRpc {
  private child?: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private buffer = '';
  private readonly decoder = new StringDecoder('utf8');
  private readonly pending = new Map<number, { method:string; resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private closed = false;
  private failureCode='CODEX_UNAVAILABLE';
  private identity?: ProcessIdentity;
  private readonly inspector = new NativeProcessInspector();
  constructor(private readonly cwd: string, private readonly executable: string | undefined,
    private readonly notify: (method: string, params: any, id?: string | number) => void,
    private readonly exited: () => void,
    private readonly recordIdentity?: (identity:ProcessIdentity)=>void) {}
  async start(): Promise<void> {
    this.child = spawn(resolveCodexExecutable(this.executable), ['app-server','--listen','stdio://'], {
      cwd: this.cwd, env: {...analysisEnvironment(),ARKAD_MCP_ALLOW_PROCESS_MUTATIONS:'false'}, shell: false, windowsHide: true, stdio: ['pipe','pipe','pipe'],
    });
    this.child.on('error', (error:NodeJS.ErrnoException) => {this.failureCode=error.code==='ENOENT'?'CODEX_NOT_FOUND':error.code==='EACCES'?'OS_EXECUTION_DENIED':'CODEX_UNAVAILABLE';this.fail();});
    this.child.once('close', () => { this.fail(); this.exited(); });
    this.child.stdin.on('error', () => this.fail());
    // Errors can contain credentials or source. Only structured RPC errors leave this client.
    this.child.stderr.on('data',(bytes:Buffer)=>{if(/permission denied|operation not permitted|read-only database/i.test(bytes.toString()))this.failureCode='LOCAL_ACCESS_DENIED';});
    this.child.stdout.on('data', (bytes: Buffer) => {
      this.buffer += this.decoder.write(bytes);
      if (Buffer.byteLength(this.buffer) > 2_097_152) { this.fail(); void this.close(); return; }
      let end: number;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0,end); this.buffer = this.buffer.slice(end+1);
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line);
          if (typeof message.method === 'string') this.notify(message.method,message.params,message.id);
          else {
            const request = this.pending.get(message.id); if (!request) continue;
            this.pending.delete(message.id); clearTimeout(request.timer);
            if (message.error) request.reject(rpcError(request.method,message.error));
            else request.resolve(message.result);
          }
        } catch { this.fail(); }
      }
    });
    for(let attempt=0;attempt<3&&!this.closed;attempt++){
      let list:ProcessIdentity[];try{list=await this.inspector.list();}catch{throw new Error('PROCESS_INSPECTION_DENIED');}
      const identity=list.find(value=>value.pid===this.child?.pid);
      if(identity){this.identity=identity;this.recordIdentity?.(identity);break;}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if(!this.identity)throw new Error(this.closed?this.failureCode:'APP_SERVER_IDENTITY_UNVERIFIED');
    await this.request('initialize', { clientInfo: { name: 'arkad_mini_app', version: '0.1.0' }, capabilities: { experimentalApi: true } });
    this.send({ method: 'initialized', params: {} });
  }
  private send(message: unknown): void {
    if (this.closed || !this.child || this.child.stdin.destroyed || this.child.stdin.writableLength > 131072) throw new Error(this.failureCode);
    this.child.stdin.write(JSON.stringify(message)+'\n');
  }
  private request(method: string, params: unknown): Promise<any> {
    const id = ++this.sequence;
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('RPC_TIMEOUT_NO_RETRY')); },30000);
      this.pending.set(id,{method,resolve,reject,timer});
      try { this.send({id,method,params}); } catch(error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  call(method: string, params: unknown = {}): Promise<any> {
    if (!methods.has(method)) return Promise.reject(new Error('RPC_METHOD_DENIED'));
    return this.request(method,params);
  }
  answer(id: string | number, result: unknown): void { this.send({id,result}); }
  private fail(): void {
    this.closed = true;
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(new Error(this.failureCode)); }
    this.pending.clear();
  }
  async close(): Promise<void> {
    const child = this.child; if (!child) return;
    let captured:ProcessIdentity[]=[];
    if(this.identity){try{const list=await this.inspector.list();captured=descendants(this.identity,list);}catch{/* Close stdio first even if diagnostics are unavailable. */}}
    child.stdin.end();
    await Promise.race([new Promise<void>(resolve => child.once('close',resolve)),new Promise(resolve => setTimeout(resolve,1000))]);
    if(this.identity){try{const list=await this.inspector.list();if(list.some(value=>sameProcess(value,this.identity!))||captured.some(target=>list.some(value=>sameProcess(value,target))))await this.inspector.stopTree(this.identity,captured);}catch{if(child.exitCode===null&&child.signalCode===null)child.kill();this.fail();throw new Error('PROCESS_CLEANUP_UNVERIFIED');}}
    else if (child.exitCode === null && child.signalCode === null) child.kill();
    this.fail();
  }
}
