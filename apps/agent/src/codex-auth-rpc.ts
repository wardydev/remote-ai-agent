import { spawn,type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import os from 'node:os';
import path from 'node:path';
import { resolveCodexExecutable } from './codex-usage.js';
import { analysisConfigOverrides, analysisEnvironment } from './codex-execution.js';
import { NativeProcessInspector,sameProcess,descendants,type ProcessInspector } from './processes.js';
import type { ProcessIdentity } from './ledger.js';
import { classifyAnalysisFailure } from './analysis-diagnostics.js';
import type { CodexAuthProgress } from '@remote/protocol';

export class AuthRpcError extends Error {constructor(readonly code:NonNullable<CodexAuthProgress['code']>){super(code);}}
export function authError(error:unknown):CodexAuthProgress['code']{
 if(error instanceof AuthRpcError)return error.code;
 return 'RPC_FAILED';
}
function providerError(value:unknown):AuthRpcError{
 const raw=typeof value==='string'?value:JSON.stringify(value??{});
 if (/device.*(?:disabled|not enabled|not allowed|unavailable)|enable.*device/i.test(raw)) return new AuthRpcError('DEVICE_LOGIN_UNAVAILABLE');
 if (/unknown variant|method not found|unsupported|experimental|invalid params/i.test(raw)) return new AuthRpcError('UNSUPPORTED');
 const { reason } = classifyAnalysisFailure({ exitCode: 1, diagnostics: raw });
 const code: NonNullable<CodexAuthProgress['code']> = reason === 'AUTHENTICATION' ? 'NOT_AUTHENTICATED'
   : ['RATE_LIMIT','CONFIGURATION','NETWORK','POLICY','SANDBOX_SETUP','SANDBOX_UNSUPPORTED','FILESYSTEM_ACCESS','UPSTREAM_DENIED','MODEL_UNAVAILABLE','TLS'].includes(reason) ? reason as NonNullable<CodexAuthProgress['code']> : 'RPC_FAILED';
 return new AuthRpcError(code);
}
export interface AuthSession {
 identity?:ProcessIdentity;
 credentialStore?:'file'|'auto'|'keyring';
 start(onIdentity:(identity:ProcessIdentity)=>void):Promise<void>;
 request(method:'account/read'|'account/login/start'|'account/login/cancel'|'account/logout'|'account/rateLimits/read'|'config/read',params?:unknown):Promise<unknown>;
 waitLogin(loginId:string,signal:AbortSignal,deadline:number):Promise<void>;
 close():Promise<void>;
}
export class CodexAuthRpc implements AuthSession {
 identity?:ProcessIdentity;
 credentialStore?:'file'|'auto'|'keyring';
 private child?:ChildProcessWithoutNullStreams;private closed=false;private seq=0;private bytes=0;private buffer='';private decoder=new StringDecoder('utf8');
 private readonly pending=new Map<number,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 private readonly logins=new Map<string,{success:boolean;error?:unknown}>();private failure?:AuthRpcError;
 private closedPromise?:Promise<void>;
 constructor(private readonly executable?:string,private readonly inspector:ProcessInspector=new NativeProcessInspector(),private readonly launch:typeof spawn=spawn,
  private readonly diagnostic?:{cwd:string;onError:(text:string)=>void;dataDirectory?:string;privatePaths?:string[]}){}
 async start(onIdentity:(identity:ProcessIdentity)=>void):Promise<void>{
  let executable:string;try{executable=resolveCodexExecutable(this.executable);}catch{throw new AuthRpcError('UNSUPPORTED');}
  const args=['app-server','--listen','stdio://',...(this.diagnostic?['--strict-config','-c','approval_policy="never"',...analysisConfigOverrides(process.env, process.platform, { workspace: this.diagnostic.cwd, dataDirectory: this.diagnostic.dataDirectory, privatePaths: this.diagnostic.privatePaths })]:[])];
  this.child=this.launch(executable,args,{shell:false,windowsHide:true,detached:true,cwd:this.diagnostic?.cwd??os.homedir(),env:analysisEnvironment(),stdio:['pipe','pipe','pipe']}) as ChildProcessWithoutNullStreams;
  this.closedPromise=new Promise(resolve=>this.child!.once('close',()=>{this.closed=true;this.fail(this.failure??new AuthRpcError('RPC_FAILED'));resolve();}));
  this.child.on('error',()=>this.fail(new AuthRpcError('RPC_FAILED')));this.child.stdin.on('error',()=>this.fail(new AuthRpcError('RPC_FAILED')));
  this.child.stderr.on('data',(chunk:Buffer)=>{this.bytes+=chunk.length;this.diagnostic?.onError(chunk.toString('utf8').slice(0,65536));if(this.bytes>1_048_576)this.fail(new AuthRpcError('RPC_FAILED'));});
  this.child.stdout.on('data',(chunk:Buffer)=>{
   this.bytes+=chunk.length;if(this.bytes>1_048_576){this.fail(new AuthRpcError('RPC_FAILED'));return;}
   this.buffer+=this.decoder.write(chunk);let newline:number;
   while((newline=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,newline);this.buffer=this.buffer.slice(newline+1);if(!line.trim())continue;
    try{this.receive(JSON.parse(line));}catch{this.fail(new AuthRpcError('RPC_FAILED'));}
   }
  });
  // Persist a verified OS identity before sending even initialize/account RPCs.
  // Destructive auth calls never occur inside the spawn/identity crash gap.
  for(let i=0;i<3&&!this.closed;i++){
   const list=await this.inspector.list();const found=list.find(value=>value.pid===this.child?.pid&&(!path.isAbsolute(executable)||path.normalize(value.executable).toLowerCase()===path.normalize(executable).toLowerCase()));
   if(found){this.identity=found;onIdentity(found);break;}await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!this.identity)throw new AuthRpcError('PROCESS_UNKNOWN');
  await this.call('initialize',{clientInfo:{name:'remote_ai_agent_auth',version:'0.1.0'},capabilities:{experimentalApi:true}});
  this.send({method:'initialized',params:{}});
  const config=await this.request('config/read',{includeLayers:false}) as {config?:{cli_auth_credentials_store?:unknown}};
  const store=config?.config?.cli_auth_credentials_store;
  if(store==='file'||store==='auto'||store==='keyring')this.credentialStore=store;
  else if(!this.diagnostic)throw new AuthRpcError('UNSUPPORTED');
 }
 private receive(message:unknown):void{
  if(!message||typeof message!=='object'||Array.isArray(message))throw new Error();const value=message as Record<string,unknown>;
  if(typeof value.method==='string'){
   if('id'in value){this.fail(new AuthRpcError('UNSUPPORTED'));return;}
   if(value.method==='account/login/completed'){
    const params=value.params as {loginId?:unknown;success?:unknown;error?:unknown};
    if(typeof params?.loginId==='string'&&params.loginId.length<=200&&typeof params.success==='boolean')this.logins.set(params.loginId,{success:params.success,error:params.error});
    if(this.logins.size>8)this.logins.delete(this.logins.keys().next().value!);
   }return;
  }
  if(typeof value.id!=='number')return;const pending=this.pending.get(value.id);if(!pending)return;
  this.pending.delete(value.id);clearTimeout(pending.timer);if(value.error){this.diagnostic?.onError(JSON.stringify(value.error).slice(0,65536));pending.reject(providerError(value.error));}else pending.resolve(value.result);
 }
 private send(value:unknown):void{if(this.closed||this.failure||!this.child||this.child.stdin.destroyed)throw this.failure??new AuthRpcError('RPC_FAILED');this.child.stdin.write(JSON.stringify(value)+'\n');}
 private call(method:string,params?:unknown):Promise<unknown>{
  if(this.failure||this.closed)return Promise.reject(this.failure??new AuthRpcError('RPC_FAILED'));
  const id=++this.seq;
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(new AuthRpcError('NETWORK'));},15000);this.pending.set(id,{resolve,reject,timer});try{this.send({id,method,...(params===undefined?{}:{params})});}catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}});
 }
 request(method:Parameters<AuthSession['request']>[0],params?:unknown):Promise<unknown>{
  if(this.diagnostic&&method!=='config/read')return Promise.reject(new AuthRpcError('UNSUPPORTED'));
  if(!['account/read','account/login/start','account/login/cancel','account/logout','account/rateLimits/read','config/read'].includes(method))return Promise.reject(new AuthRpcError('UNSUPPORTED'));
  return this.call(method,params);
 }
 inspect(method:'config/read'|'configRequirements/read'|'windowsSandbox/readiness'):Promise<unknown>{
  if(!this.diagnostic||!['config/read','configRequirements/read','windowsSandbox/readiness'].includes(method))return Promise.reject(new AuthRpcError('UNSUPPORTED'));
  return this.call(method,method==='config/read'?{includeLayers:false}:undefined);
 }
 async waitLogin(id:string,signal:AbortSignal,deadline:number):Promise<void>{
  while(Date.now()<deadline){if(signal.aborted)throw new AuthRpcError('CANCELLED');if(this.failure)throw this.failure;if(this.closed)throw new AuthRpcError('INTERRUPTED');
   const result=this.logins.get(id);if(result){if(!result.success)throw providerError(result.error);return;}
   await new Promise(resolve=>setTimeout(resolve,100));
  }throw new AuthRpcError('LOGIN_EXPIRED');
 }
 private fail(error:AuthRpcError):void{this.failure=error;for(const item of this.pending.values()){clearTimeout(item.timer);item.reject(error);}this.pending.clear();}
 async close():Promise<void>{
  if(!this.child)return;this.child.stdin.end();await Promise.race([this.closedPromise,new Promise(resolve=>setTimeout(resolve,800))]);
  if(!this.closed){
   if(!this.identity)throw new AuthRpcError('PROCESS_UNKNOWN');const list=await this.inspector.list();
   if(list.some(value=>sameProcess(value,this.identity!)))await this.inspector.stopTree(this.identity,descendants(this.identity,list));
   await Promise.race([this.closedPromise,new Promise(resolve=>setTimeout(resolve,1000))]);
   const after=await this.inspector.list();if(after.some(value=>sameProcess(value,this.identity!)))throw new AuthRpcError('PROCESS_UNKNOWN');
  }
  this.fail(new AuthRpcError('INTERRUPTED'));this.child.stdout.removeAllListeners('data');this.child.stderr.removeAllListeners('data');
 }
}
