import {CodexAuthCoordinator} from '../apps/agent/src/codex-auth.js';
import {ExecutionLedger} from '../apps/agent/src/ledger.js';
import type {AuthSession} from '../apps/agent/src/codex-auth-rpc.js';
import { describe,it,expect,vi,afterEach } from 'vitest';
import { createHash,createHmac,randomUUID } from 'node:crypto';
import { mkdtemp,writeFile,rm,realpath,symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createController } from '../apps/controller/src/server.js';
import { verifyMiniInitData,MiniTokens } from '../apps/controller/src/mini-auth.js';
import { MiniCipher,type MiniStore,type MiniSession } from '../apps/controller/src/mini-store.js';
import { miniCommandSchema,type MiniCommand,type MiniPacket,type TerminalRequest,type TerminalFrame } from '../packages/protocol/src/index.js';
import { MiniRuntime } from '../apps/agent/src/mini-runtime.js';
import { prepareGit,git,gitSnapshot,safeGitFile } from '../apps/agent/src/mini-git.js';
import type { ScriptRegistry } from '../apps/agent/src/script-registry.js';
import {CodexRpcError} from '../apps/agent/src/mini-rpc.js';
import type { NativeRpc } from '../apps/agent/src/mini-rpc.js';
import { installMiniApp } from '../apps/controller/src/mini-app.js';
import { controllerConfigSchema } from '../apps/controller/src/config.js';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import type { TaskStore } from '../apps/controller/src/task-store.js';

const cleanup:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{vi.useRealTimers();await Promise.all(cleanup.splice(0).map(fn=>fn()));});
const bot='12345:test-token',owner='123';
function signed(user=owner,date=Math.floor(Date.now()/1000)) {
  const fields=new URLSearchParams({auth_date:String(date),query_id:'native-query',user:JSON.stringify({id:Number(user),first_name:'Dad'})});
  const data=[...fields].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join('\n');
  fields.set('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(bot).digest()).update(data).digest('hex'));return fields.toString();
}
async function directory(){const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'mini-test-')));cleanup.push(()=>rm(dir,{recursive:true,force:true}));return dir;}
const base=()=>({id:randomUUID(),sessionId:randomUUID(),projectId:'demo',actorId:owner,expiresAt:Date.now()+120000});
function events(packets:MiniPacket[]){const groups=new Map<string,MiniPacket[]>();for(const packet of packets)groups.set(packet.eventId,[...(groups.get(packet.eventId)??[]),packet]);return [...groups.values()].map(parts=>JSON.parse(Buffer.concat(parts.sort((a,b)=>a.part-b.part).map(p=>Buffer.from(p.body,'base64'))).toString()));}
async function runtimeFixture(authReady=()=>true){
  const dir=await directory(),records=new Map<string,any>();
  const ledger={workflow:(id:string,value?:unknown)=>{if(value!==undefined)records.set(id,structuredClone(value));return structuredClone(records.get(id));}};
  const registry={project:(id:string)=>id==='demo'?{path:dir}:undefined}as unknown as ScriptRegistry;
  let notify:(method:string,params:any,id?:string|number)=>void=()=>{};
  const call=vi.fn(async(method:string)=>method==='turn/start'?{turn:{id:'turn-1'}}:{thread:{id:'thread-1'}}),answer=vi.fn(),close=vi.fn(async()=>{});
  const rpc:NativeRpc={start:vi.fn(async()=>{}),call,answer,close};
  const factory=vi.fn((_cwd:string,fn:typeof notify)=>{notify=fn;return rpc;});
  const runtime=new MiniRuntime(registry,ledger,dir,undefined,true,authReady,factory);
  cleanup.push(()=>runtime.close());
  const open:MiniCommand={...base(),action:'open'};await runtime.execute(open);
  const command=(action:MiniCommand['action'],fields:object={})=>({...base(),sessionId:open.sessionId,action,...fields}as MiniCommand);
  return{runtime,command,call,answer,close,records,ledger,registry,dir,factory,notify:(method:string,params:any,id?:string|number)=>notify(method,params,id),open};
}
describe('Mini App delivery quarantine',()=>{
  it('keeps unknown-session history across restart and allows healthy sessions to deliver',async()=>{
    const f=await runtimeFixture(),old=f.open.sessionId,queued=structuredClone(f.records.get('mini:'+old).outbox),thread=f.records.get('mini:'+old).threadId;
    expect(f.runtime.rejectDelivery({sessionId:old,sequence:999999,code:'UNKNOWN_SESSION'})).toBe(false);
    expect(f.runtime.rejectDelivery({sessionId:old,sequence:queued[0].sequence,code:'UNKNOWN_SESSION'})).toBe(true);
    expect(f.records.get('mini:'+old).outbox).toEqual(queued);expect(f.records.get('mini:'+old).threadId).toBe(thread);expect(f.runtime.packets().some(p=>p.sessionId===old)).toBe(false);
    const healthy={...base(),action:'open' as const};await f.runtime.execute(healthy);expect(f.runtime.packets().some(p=>p.sessionId===healthy.sessionId)).toBe(true);
    await f.runtime.close();const restarted=new MiniRuntime(f.registry,f.ledger,f.dir,undefined,true,()=>true,f.factory);cleanup.push(()=>restarted.close());
    expect(restarted.packets().some(p=>p.sessionId===old)).toBe(false);expect(f.records.get('mini:'+old).threadId).toBe(thread);expect(f.records.get('mini:'+old).outbox.slice(0,queued.length)).toEqual(queued);
    await restarted.execute({...f.open,id:randomUUID(),actorId:'999'});expect(f.records.get('mini:'+old).deliveryHold).toBeDefined();
    await restarted.execute({...f.open,id:randomUUID(),projectId:'wrong'});expect(f.records.get('mini:'+old).deliveryHold).toBeDefined();
    await restarted.execute(f.open);expect(f.records.get('mini:'+old).deliveryHold).toBeDefined();
    await restarted.execute({...f.open,id:randomUUID()});expect(f.records.get('mini:'+old).deliveryHold).toBeUndefined();expect(restarted.packets().some(p=>p.sessionId===old)).toBe(true);expect(f.records.get('mini:'+old).threadId).toBe(thread);
  });
});
describe('Mini App authentication and storage',()=>{
  it('validates Telegram signature, owner, expiry, future timestamps and duplicate fields',()=>{
    expect(verifyMiniInitData(signed(),bot,owner)).toBe(true);
    expect(verifyMiniInitData(signed('456'),bot,owner)).toBe(false);
    expect(verifyMiniInitData(signed(),bot+'wrong',owner)).toBe(false);
    expect(verifyMiniInitData(signed(owner,Math.floor(Date.now()/1000)-301),bot,owner)).toBe(false);
    expect(verifyMiniInitData(signed(owner,Math.floor(Date.now()/1000)+100),bot,owner)).toBe(false);
    expect(verifyMiniInitData(signed()+'&auth_date=1',bot,owner)).toBe(false);
  });
  it('expires/revokes browser tokens and never uses bot/agent tokens as browser credentials',()=>{
    vi.useFakeTimers();const tokens=new MiniTokens(),token=tokens.issue();expect(tokens.valid(token)).toBe(true);expect(tokens.valid(bot)).toBe(false);tokens.revoke(token);expect(tokens.valid(token)).toBe(false);const next=tokens.issue();vi.advanceTimersByTime(3600001);expect(tokens.valid(next)).toBe(false);
  });
  it('encrypts at rest, detects corruption and refuses the wrong key',()=>{
    const cipher=new MiniCipher('ab'.repeat(32)),sealed=cipher.seal({text:'private source and cookie'});expect(sealed).not.toContain('private');expect(cipher.open(sealed)).toEqual({text:'private source and cookie'});expect(()=>new MiniCipher('cd'.repeat(32)).open(sealed)).toThrow();const bytes=Buffer.from(sealed,'base64');bytes[15]=bytes[15]!^1;expect(()=>cipher.open(bytes.toString('base64'))).toThrow();
  });
  it('rejects arbitrary RPC fields, unknown actions and malformed terminal dimensions',()=>{
    expect(miniCommandSchema.safeParse({...base(),action:'account/logout'}).success).toBe(false);
    expect(miniCommandSchema.safeParse({...base(),action:'open',cwd:'C:/outside'}).success).toBe(false);
    expect(miniCommandSchema.safeParse({...base(),action:'terminal.resize',cols:0,rows:5}).success).toBe(false);
  });
});
describe('Mini App native session boundaries',()=>{
  it('parks idle chat for auth and resumes the same thread in a new native process',async()=>{
    let ready=true;const f=await runtimeFixture(()=>ready);const before=structuredClone(f.records.get('mini:'+f.open.sessionId));
    ready=false;await f.runtime.parkForAuth();expect(f.close).toHaveBeenCalledTimes(1);expect(f.runtime.busy()).toBe(false);
    const parked=f.records.get('mini:'+f.open.sessionId);expect(parked.threadId).toBe('thread-1');expect(parked.commands).toEqual(before.commands);expect(parked.status).toBe('parked');expect(parked.process).toBeUndefined();
    expect(events(f.runtime.packets()).some(e=>e.kind==='state'&&e.data.reason==='ACCOUNT_CHANGE_THREAD_PRESERVED')).toBe(true);
    await f.runtime.execute(f.command('open'));expect(f.factory).toHaveBeenCalledTimes(1);expect(events(f.runtime.packets()).some(e=>e.data.code==='CODEX_AUTH_BUSY_OR_UNVERIFIED')).toBe(true);
    ready=true;await f.runtime.execute(f.command('turn',{text:'Lanjutkan dengan akun baru',mode:'discuss'}));expect(f.factory).toHaveBeenCalledTimes(2);expect(f.call).toHaveBeenCalledWith('thread/resume',expect.objectContaining({threadId:'thread-1'}));expect(f.call).toHaveBeenCalledWith('turn/start',expect.objectContaining({threadId:'thread-1'}));
  });
  it.each(['vps-01','rdp-01'])('switches free to plus on %s and continues the saved thread with a fresh process',async agentId=>{
    let auth:CodexAuthCoordinator|undefined;const f=await runtimeFixture(()=>!auth?.blocksAnalysis());const authLedger=new ExecutionLedger(':memory:');let identity:string|null='old-free';const accountCalls:string[]=[];
    const session=():AuthSession=>({credentialStore:'file',async start(onIdentity){onIdentity({pid:12345,parentPid:1,createdAt:'fixture',executable:'/fixture/codex'});},async close(){},async request(method){accountCalls.push(method);if(method==='account/read')return {account:identity?{type:'chatgpt',email:identity+'@example.test',planType:identity==='old-free'?'free':'plus'}:null,userId:identity};if(method==='account/logout'){identity=null;return {};}if(method==='account/login/start')return {type:'chatgptDeviceCode',loginId:'new-login',verificationUrl:'https://auth.openai.com/codex/device',userCode:'123456'};if(method==='account/rateLimits/read')return {rateLimits:{primary:{usedPercent:0}}};return {};},async waitLogin(){identity='new-plus';}});
    auth=new CodexAuthCoordinator(authLedger,'test-agent-secret',{agentId,session,quiesceUsage:async()=>{await f.runtime.parkForAuth();return true;}});
    try{
      const command={id:randomUUID(),actorId:owner,action:'switch' as const,expiresAt:new Date(Date.now()+600000).toISOString()};auth.execute(command);
      await vi.waitFor(()=>expect(authLedger.authOperation(command.id)?.progress.status).toBe('succeeded'));await vi.waitFor(()=>expect(auth!.busy()).toBe(false));
      expect(auth.state().plan).toBe('plus');expect(auth.state().accountMasked).toBe('n***@e***.test');expect(f.close).toHaveBeenCalledTimes(1);expect(f.records.get('mini:'+f.open.sessionId).threadId).toBe('thread-1');
      await f.runtime.execute(f.command('turn',{text:'Lanjut dari percakapan sebelumnya',mode:'discuss'}));expect(f.factory).toHaveBeenCalledTimes(2);expect(f.call).toHaveBeenCalledWith('thread/resume',expect.objectContaining({threadId:'thread-1'}));expect(f.call).toHaveBeenCalledWith('turn/start',expect.objectContaining({threadId:'thread-1'}));expect(accountCalls.filter(method=>method==='account/login/start')).toHaveLength(1);
    }finally{await auth.stop();authLedger.close();}
  });
  it('does not close active turns or terminals, and explains each blocker',async()=>{
    const f=await runtimeFixture();await f.runtime.execute(f.command('turn',{text:'Sedang bekerja',mode:'discuss'}));
    await expect(f.runtime.parkForAuth()).rejects.toThrow('AUTH_SESSION_ACTIVE');expect(f.close).not.toHaveBeenCalled();
    f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});await f.runtime.execute(f.command('terminal.open'));
    await expect(f.runtime.parkForAuth()).rejects.toThrow('AUTH_TERMINAL_OPEN');expect(f.close).not.toHaveBeenCalled();
    await f.runtime.execute(f.command('terminal.close'));await f.runtime.parkForAuth();expect(f.close).toHaveBeenCalledTimes(1);expect(f.records.get('mini:'+f.open.sessionId).threadId).toBe('thread-1');
  });
  it('keeps pending approvals and uncertain native processes as explicit auth blockers',async()=>{
    const f=await runtimeFixture();await f.runtime.execute(f.command('turn',{text:'Perbaiki setelah approval',mode:'code'}));f.notify('item/commandExecution/requestApproval',{command:'node --check app.js'},42);
    await expect(f.runtime.parkForAuth()).rejects.toThrow('AUTH_APPROVAL_PENDING');expect(f.close).not.toHaveBeenCalled();expect(f.answer).not.toHaveBeenCalled();
    const other=await runtimeFixture();other.close.mockRejectedValueOnce(new Error('cannot verify process exit'));await expect(other.runtime.parkForAuth()).rejects.toThrow('AUTH_SESSION_UNCERTAIN');expect(other.runtime.busy()).toBe(true);expect(other.records.get('mini:'+other.open.sessionId).threadId).toBe('thread-1');
    await expect(other.runtime.parkForAuth()).rejects.toThrow('AUTH_SESSION_UNCERTAIN');
  });
  it('blocks new turns while idle native processes are closing and keeps the history on resume failure',async()=>{
    const f=await runtimeFixture();let release:()=>void=()=>{};f.close.mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve;}));const parking=f.runtime.parkForAuth();
    await f.runtime.execute(f.command('turn',{text:'Do not start during parking',mode:'discuss'}));expect(f.call.mock.calls.filter(([method])=>method==='turn/start')).toHaveLength(0);release();await parking;
    f.call.mockImplementation(async(method:string)=>{if(method==='thread/resume')throw new Error('ACCOUNT_THREAD_DENIED');return {thread:{id:'unexpected'}};});
    await f.runtime.execute(f.command('open'));expect(f.records.get('mini:'+f.open.sessionId).threadId).toBe('thread-1');expect(f.call.mock.calls.filter(([method])=>method==='thread/start')).toHaveLength(1);expect(events(f.runtime.packets()).some(e=>e.data.code==='ACCOUNT_THREAD_DENIED')).toBe(true);
  });
  it('preflights all sessions before closing any when one session still has a terminal',async()=>{
    const f=await runtimeFixture();const second={...base(),action:'open'}as MiniCommand;await f.runtime.execute(second);await f.runtime.execute({...f.command('terminal.open'),sessionId:second.sessionId});
    await expect(f.runtime.parkForAuth()).rejects.toThrow('AUTH_TERMINAL_OPEN');expect(f.close).not.toHaveBeenCalled();
  });
  it('opens the project terminal despite a failed saved AI thread without replacing its history',async()=>{
    const f=await runtimeFixture();await f.runtime.parkForAuth();f.call.mockImplementation(async(method:string)=>{if(method==='thread/resume')throw new CodexRpcError(method,-32000,'POLICY_OR_PERMISSION');return {thread:{id:'thread-1'}};});
    await f.runtime.execute(f.command('open'));expect(events(f.runtime.packets()).some(e=>e.kind==='error'&&e.data.diagnostic?.method==='thread/resume')).toBe(true);
    const count=f.call.mock.calls.filter(([method])=>method==='thread/resume').length;await f.runtime.execute(f.command('open',{surface:'terminal'}));await f.runtime.execute(f.command('terminal.open'));
    expect(f.call.mock.calls.filter(([method])=>method==='thread/resume')).toHaveLength(count);expect(f.call).toHaveBeenCalledWith('process/spawn',expect.anything());expect(f.records.get('mini:'+f.open.sessionId).threadId).toBe('thread-1');
    await f.runtime.execute(f.command('terminal.close'));f.call.mockImplementation(async(method:string)=>method==='turn/start'?{turn:{id:'next-turn'}}:{thread:{id:'thread-1'}});await f.runtime.execute(f.command('turn',{mode:'discuss',text:'resume now'}));expect(f.call.mock.calls.filter(([method])=>method==='thread/resume')).toHaveLength(count+1);
  });
  it('reports the exact blocking session and closes its terminal without an attached browser channel',async()=>{
    const f=await runtimeFixture();await f.runtime.execute(f.command('terminal.open'));const second={...base(),action:'open',surface:'terminal'}as MiniCommand;await f.runtime.execute(second);await f.runtime.execute({...second,id:randomUUID(),action:'terminal.open'});
    const error=events(f.runtime.packets()).find(e=>e.kind==='error'&&e.data.code==='WORKSPACE_IN_USE');expect(error.data.blockers).toEqual([{sessionId:f.open.sessionId,projectId:'demo',status:'terminal_open'}]);
    await f.runtime.execute(f.command('terminal.close'));await f.runtime.execute({...second,id:randomUUID(),action:'terminal.open'});expect(f.call.mock.calls.filter(([method])=>method==='process/spawn')).toHaveLength(2);
    await f.runtime.execute({...second,id:randomUUID(),action:'terminal.close'});await f.runtime.execute({...second,id:randomUUID(),action:'terminal.close'});expect(f.call.mock.calls.filter(([method])=>method==='process/kill')).toHaveLength(2);
  });
  it('archives only after native process closure is verified and preserves thread and journal for restore',async()=>{
    const f=await runtimeFixture();await f.runtime.execute(f.command('archive'));expect(f.close).toHaveBeenCalledTimes(1);expect(f.records.get('mini:'+f.open.sessionId)).toMatchObject({status:'archived',threadId:'thread-1'});expect(f.runtime.busy()).toBe(false);
    await f.runtime.execute(f.command('open'));expect(f.call).toHaveBeenCalledWith('thread/resume',expect.objectContaining({threadId:'thread-1'}));
    const other=await runtimeFixture();other.close.mockRejectedValueOnce(new Error('PROCESS_CLEANUP_UNVERIFIED'));const command=other.command('archive');await other.runtime.execute(command);expect(other.records.get('mini:'+other.open.sessionId).status).not.toBe('archived');expect(events(other.runtime.packets()).some(e=>e.kind==='error'&&e.data.commandId===command.id)).toBe(true);
  });
  it('keeps discussion available during terminal activity and allows approved coding after the terminal is ended',async()=>{
    const f=await runtimeFixture(),binding={sessionId:f.open.sessionId,connectionId:randomUUID(),projectId:'demo',actorId:owner,expiresAt:Date.now()+30000};
    await f.runtime.terminal({...binding,action:'attach'});await f.runtime.execute(f.command('turn',{text:'Jelaskan file tanpa perubahan',mode:'discuss'}));
    expect((f.call.mock.calls.filter(([method])=>method==='turn/start').at(-1)as any)[1].sandboxPolicy.type).toBe('readOnly');
    f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});await f.runtime.execute(f.command('turn',{text:'Edit ketika terminal aktif',mode:'code'}));expect(f.call.mock.calls.filter(([method])=>method==='turn/start')).toHaveLength(1);
    await f.runtime.terminal({...binding,action:'close'});await f.runtime.execute(f.command('turn',{text:'Perbaiki minor setelah terminal ditutup',mode:'code'}));expect((f.call.mock.calls.filter(([method])=>method==='turn/start').at(-1)as any)[1].sandboxPolicy.type).toBe('workspaceWrite');
    f.notify('item/commandExecution/requestApproval',{command:'node --check app.js'},77);const approval=events(f.runtime.packets()).find(e=>e.kind==='approval');await f.runtime.execute(f.command('approval',{approvalId:approval.data.id,accept:true}));expect(f.answer).toHaveBeenCalledWith(77,{decision:'accept'});
  });
  it('streams ordered terminal input/output without task or keystroke journals, reattaches without spawning twice',async()=>{
    const f=await runtimeFixture(),frames:TerminalFrame[]=[];f.runtime.terminalSink=frame=>frames.push(frame);
    const binding={sessionId:f.open.sessionId,connectionId:randomUUID(),projectId:'demo',actorId:owner,expiresAt:Date.now()+30000};
    await f.runtime.terminal({...binding,action:'attach'});expect(frames.some(frame=>frame.type==='state'&&frame.status==='ready'&&frame.cwd===f.dir)).toBe(true);
    const packets=structuredClone(f.runtime.packets());
    await f.runtime.terminal({...binding,action:'input',sequence:1,data:'node --version\r'});
    await vi.waitFor(()=>expect(frames.some(frame=>frame.type==='ack'&&frame.sequence===1)).toBe(true));
    f.notify('process/outputDelta',{processHandle:'terminal',deltaBase64:Buffer.from('v24.0.0\r\n').toString('base64')});
    expect(frames.some(frame=>frame.type==='output')).toBe(true);expect(f.runtime.packets()).toEqual(packets);
    await f.runtime.terminal({...binding,action:'input',sequence:1,data:'REPLAY'});
    expect(f.call.mock.calls.filter(([method])=>method==='process/writeStdin')).toHaveLength(1);
    await f.runtime.terminal({...binding,action:'detach'});await f.runtime.terminal({...binding,connectionId:randomUUID(),action:'attach'});
    expect(f.call.mock.calls.filter(([method])=>method==='process/spawn')).toHaveLength(1);
    expect(f.call.mock.calls.some(([method])=>method==='process/kill')).toBe(false);
  });
  it('rejects cross-project, actor, viewer and expired terminal bindings',async()=>{
    const f=await runtimeFixture(),frames:TerminalFrame[]=[];f.runtime.terminalSink=frame=>frames.push(frame);
    const binding={sessionId:f.open.sessionId,connectionId:randomUUID(),projectId:'demo',actorId:owner,expiresAt:Date.now()+30000};
    await f.runtime.terminal({...binding,actorId:'999',action:'attach'});await f.runtime.terminal({...binding,projectId:'other',action:'attach'});
    expect(f.call.mock.calls.some(([method])=>method==='process/spawn')).toBe(false);
    await f.runtime.terminal({...binding,action:'attach'});
    await f.runtime.terminal({...binding,connectionId:randomUUID(),action:'input',sequence:1,data:'wrong viewer'});
    await f.runtime.terminal({...binding,expiresAt:Date.now()-1,action:'input',sequence:1,data:'expired'});
    expect(f.call.mock.calls.some(([method])=>method==='process/writeStdin')).toBe(false);
    expect(frames.filter(frame=>frame.type==='error').length).toBeGreaterThanOrEqual(4);
  });
  it('starts discussion read-only and never replays duplicate turns',async()=>{
    const f=await runtimeFixture(),command=f.command('turn',{text:'Periksa file',mode:'discuss'});await f.runtime.execute(command);await f.runtime.execute(command);
    expect(f.call.mock.calls.filter(([method])=>method==='turn/start')).toHaveLength(1);
    expect((f.call.mock.calls.find(([method])=>method==='turn/start')as any)[1].sandboxPolicy.type).toBe('readOnly');
    f.notify('item/commandExecution/requestApproval',{command:'write file'},1);expect(f.answer).toHaveBeenCalledWith(1,{decision:'decline'});
  });
  it('keeps native thread context, uses explicit coding permissions and single-use approvals',async()=>{
    const f=await runtimeFixture();await f.runtime.execute(f.command('turn',{text:'Perbaiki minor',mode:'code'}));f.notify('item/commandExecution/requestApproval',{command:'node --test'},42);
    const approval=events(f.runtime.packets()).find(e=>e.kind==='approval');expect(approval).toBeTruthy();
    await f.runtime.execute(f.command('approval',{approvalId:approval.data.id,accept:true}));await f.runtime.execute(f.command('approval',{approvalId:approval.data.id,accept:true}));
    expect(f.answer).toHaveBeenCalledTimes(1);expect(f.answer).toHaveBeenCalledWith(42,{decision:'accept'});
    f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});await f.runtime.execute(f.command('turn',{text:'Lanjut periksa',mode:'discuss'}));
    expect(f.call.mock.calls.filter(([method])=>method==='thread/start')).toHaveLength(1);
  });
  it('blocks Codex work while a manual terminal owns the workspace',async()=>{
    const f=await runtimeFixture();await f.runtime.execute(f.command('terminal.open'));await f.runtime.execute(f.command('turn',{text:'Edit',mode:'code'}));expect(f.call.mock.calls.some(([method])=>method==='turn/start')).toBe(false);
    expect(events(f.runtime.packets()).some(e=>e.data.code==='CLOSE_TERMINAL_OR_WAIT_FOR_TURN')).toBe(true);
    await f.runtime.execute(f.command('terminal.input',{data:'echo native\r'}));expect(f.call.mock.calls.some(([method])=>method==='process/writeStdin')).toBe(true);
  });
  it('never lets another actor/workspace inject commands into an existing session',async()=>{
    const f=await runtimeFixture();await f.runtime.execute({...f.command('terminal.open'),actorId:'999'});await f.runtime.execute({...f.command('terminal.open'),projectId:'other'});expect(f.call.mock.calls.some(([method])=>method==='process/spawn')).toBe(false);
  });
  it('chunks UTF-8 output, retains an outbox until ack, and marks restart interruption without turn replay',async()=>{
    const f=await runtimeFixture();f.notify('item/agentMessage/delta',{itemId:'x',delta:'Halo Dad 🌿 '.repeat(2000)});
    const packets=f.runtime.packets();expect(packets.every(p=>Buffer.byteLength(JSON.stringify(p))<16000)).toBe(true);expect(events(packets).some(e=>e.data.params?.delta?.includes('🌿'))).toBe(true);
    const restored=new MiniRuntime(f.registry,f.ledger,f.dir,undefined,true,()=>true,f.factory);cleanup.push(()=>restored.close());expect(events(restored.packets()).some(e=>e.data.reason==='AGENT_RESTART_NO_REPLAY')).toBe(true);
    expect(f.call.mock.calls.some(([method])=>method==='turn/start')).toBe(false);
    const last=restored.packets().at(-1)!.sequence;restored.ack(f.open.sessionId,last);expect(restored.packets()).toHaveLength(0);
  });
  it('does not expose raw reasoning or auth notifications',async()=>{
    const f=await runtimeFixture();f.notify('item/reasoning/textDelta',{delta:'RAW_REASONING'});f.notify('account/updated',{apiKey:'PRIVATE_AUTH'});f.notify('item/completed',{item:{id:'r',type:'reasoning',content:['RAW_REASONING'],summary:['Allowed summary']}});
    const output=JSON.stringify(events(f.runtime.packets()));expect(output).not.toContain('RAW_REASONING');expect(output).not.toContain('PRIVATE_AUTH');expect(output).toContain('Allowed summary');
  });
  it('expires approvals with a decline instead of leaving Codex waiting forever',async()=>{
    const f=await runtimeFixture();await f.runtime.execute(f.command('turn',{text:'Check',mode:'code'}));f.notify('item/fileChange/requestApproval',{},24);vi.useFakeTimers();vi.advanceTimersByTime(300001);f.runtime.packets();expect(f.answer).toHaveBeenCalledWith(24,{decision:'decline'});
  });
  it('uses Codex to prepare a proposal, then verifies a real local commit and push separately',async()=>{
    const f=await runtimeFixture(),remote=await directory();await git(remote,['init','--bare']);await git(f.dir,['init']);await git(f.dir,['config','user.email','test@example.test']);await git(f.dir,['config','user.name','Test']);
    await writeFile(path.join(f.dir,'app.js'),'initial\n');await git(f.dir,['add','app.js']);await git(f.dir,['commit','-m','initial']);await git(f.dir,['remote','add','origin',remote]);const branch=await git(f.dir,['symbolic-ref','--short','HEAD']);await git(f.dir,['push','-u','origin',branch]);
    await writeFile(path.join(f.dir,'app.js'),'minor correction\n');await f.runtime.execute(f.command('git.prepare'));
    expect((f.call.mock.calls.find(([method])=>method==='turn/start')as any)[1].sandboxPolicy.type).toBe('readOnly');
    f.notify('item/completed',{item:{id:'proposal',type:'agentMessage',text:JSON.stringify({files:['app.js'],message:'fix: minor'})}});f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});
    await vi.waitFor(()=>expect(events(f.runtime.packets()).some(e=>e.kind==='git.review')).toBe(true));
    let review=events(f.runtime.packets()).filter(e=>e.kind==='git.review').at(-1)!.data;
    // The proposed commit itself has not run before explicit review approval.
    expect(await git(f.dir,['log','-1','--format=%s'])).toBe('initial');
    await f.runtime.execute(f.command('git.execute',{reviewId:review.id}));
    await git(f.dir,['add','app.js']);await git(f.dir,['commit','-m','fix: minor']);f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});
    await vi.waitFor(()=>expect(events(f.runtime.packets()).some(e=>e.kind==='git.receipt'&&e.data.operation==='commit'&&e.data.verified)).toBe(true));
    await f.runtime.execute(f.command('git.review',{operation:'push',files:[],message:''}));review=events(f.runtime.packets()).filter(e=>e.kind==='git.review').at(-1)!.data;
    expect(review.remoteUrl).toBe(remote);await f.runtime.execute(f.command('git.execute',{reviewId:review.id}));await git(f.dir,['push','origin',branch]);f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});
    await vi.waitFor(()=>expect(events(f.runtime.packets()).some(e=>e.kind==='git.receipt'&&e.data.operation==='push'&&e.data.verified)).toBe(true));
  });
  it('denies concurrent turns across two sessions for the same workspace',async()=>{
    const f=await runtimeFixture(),other={...base(),action:'open' as const};await f.runtime.execute(other);await f.runtime.execute(f.command('turn',{text:'Inspect',mode:'discuss'}));
    await f.runtime.execute({...base(),sessionId:other.sessionId,action:'turn',text:'Edit',mode:'code'});expect(f.call.mock.calls.filter(([method])=>method==='turn/start')).toHaveLength(1);expect(events(f.runtime.packets()).some(e=>e.data.code==='WORKSPACE_IN_USE')).toBe(true);
  });
});
describe('native workspace tools',()=>{
  it('keeps persistent process mutations behind coding approval and emits sanitized RPC diagnostics',async()=>{
    const f=await runtimeFixture(),execute=vi.fn(async()=>({ok:true,code:'OK',data:{persistent:true}}));f.runtime.workspaces={execute,describe:()=>[]} as any;
    await f.runtime.execute(f.command('turn',{mode:'discuss',text:'Bekijk alleen'}));
    f.notify('item/tool/call',{threadId:'thread-1',tool:'workspace',arguments:{action:'process.stop',name:'dev'}},'p1');await vi.waitFor(()=>expect(f.answer).toHaveBeenCalledWith('p1',expect.objectContaining({success:false})));expect(execute).not.toHaveBeenCalled();
    f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});
    await f.runtime.execute(f.command('turn',{mode:'code',text:'Stop dev'}));f.notify('item/tool/call',{threadId:'thread-1',tool:'workspace',arguments:{action:'process.stop',name:'dev'}},'p2');
    await vi.waitFor(()=>expect(events(f.runtime.packets()).some(e=>e.kind==='approval')).toBe(true));expect(execute).not.toHaveBeenCalled();
    const approval=events(f.runtime.packets()).find(e=>e.kind==='approval');await f.runtime.execute(f.command('approval',{approvalId:approval.data.id,accept:true}));expect(execute).toHaveBeenCalledOnce();
    f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});f.call.mockRejectedValueOnce(new CodexRpcError('turn/start',-32000,'POLICY_OR_PERMISSION'));
    await f.runtime.execute(f.command('turn',{mode:'discuss',text:'Read only'}));expect(events(f.runtime.packets()).find(e=>e.data.code==='CODEX_RPC_FAILED')?.data.diagnostic).toEqual({method:'turn/start',rpcCode:-32000,reason:'POLICY_OR_PERMISSION'});
  });

  it('refreshes project backend metadata every turn without exposing secrets or changing Dad messages',async()=>{
    const f=await runtimeFixture();let connections:any[]=[];const describe=vi.fn((project:string)=>{expect(project).toBe('demo');return connections;});f.runtime.workspaces={describe}as any;
    const text='Berapa rental hari ini?';await f.runtime.execute(f.command('turn',{mode:'discuss',text}));
    const params=()=> (f.call.mock.calls.filter(([method])=>method==='turn/start').at(-1)as any)[1];
    expect(params().input[0].text).toContain('"connections":[]');expect(params().input.at(-1).text).toBe(text);expect(params().sandboxPolicy).toMatchObject({type:'readOnly',networkAccess:false});
    f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});
    connections=[{id:'rently-backend',name:'Rently',origin:'https://rently.example.test',entryPath:'/admin',purpose:'Rental records',expiresAt:'2030-01-01T00:00:00.000Z',cookie:'private-cookie'}];
    await f.runtime.execute(f.command('turn',{mode:'discuss',text:'Cek lagi'}));expect(params().input[0].text).toContain('rently-backend');expect(JSON.stringify(params())).not.toContain('private-cookie');expect(describe).toHaveBeenCalledTimes(2);
    expect(events(f.runtime.packets()).filter(e=>e.kind==='user').map(e=>e.data.text)).toEqual([text,'Cek lagi']);
    f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});connections=[];await f.runtime.execute(f.command('turn',{mode:'code',text:'Periksa source saja'}));expect(params().input[0].text).not.toContain('rently-backend');expect(params().sandboxPolicy).toMatchObject({type:'workspaceWrite',networkAccess:false});
  });
  it('reports unavailable metadata in context instead of silently falling back to cookie file discovery',async()=>{
    const f=await runtimeFixture();f.runtime.workspaces={describe:()=>{throw new Error('Storage unavailable');}}as any;await f.runtime.execute(f.command('turn',{mode:'discuss',text:'Cari ID service'}));const params=(f.call.mock.calls.find(([method])=>method==='turn/start')as any)[1];expect(params.input[0].text).toContain('"status":"unavailable"');expect(params.input.at(-1).text).toBe('Cari ID service');
  });
  it('parks idle native processes and resumes the preserved project thread',async()=>{
    const f=await runtimeFixture();f.runtime.maxLiveSessions=1;const second={...base(),action:'open'}as MiniCommand;await f.runtime.execute(second);expect(events(f.runtime.packets()).some(e=>e.data.reason==='IDLE_SESSION_PARKED_THREAD_PRESERVED')).toBe(true);
    await f.runtime.execute(f.command('open'));expect(f.call.mock.calls.some(([method])=>method==='thread/resume')).toBe(true);expect(f.records.get('mini:'+f.open.sessionId).threadId).toBe('thread-1');
    await f.runtime.execute(f.command('turn',{mode:'discuss',text:'inspect only'}));await f.runtime.execute({...base(),action:'open'}as MiniCommand);expect(events(f.runtime.packets()).some(e=>e.kind==='error'&&e.data.code==='SESSION_LIMIT')).toBe(true);
  });
  it('scopes tools, enforces discussion mode, and waits for a single-use Dad approval',async()=>{
    const f=await runtimeFixture(),execute=vi.fn(async(_request:any)=>({id:randomUUID(),ok:true,code:'OK',data:{projectId:'new'}}));f.runtime.workspaces={execute}as any;
    await f.runtime.execute(f.command('turn',{mode:'discuss',text:'inspect backend'}));
    f.notify('item/tool/call',{tool:'workspace',threadId:'thread-1',arguments:{action:'backend.list',projectId:'wrong'}},'read');await vi.waitFor(()=>expect(execute).toHaveBeenCalledOnce());expect(execute.mock.calls[0]?.[0]?.operation).toEqual({action:'backend.list',projectId:'demo'});
    f.notify('item/tool/call',{tool:'workspace',threadId:'thread-1',arguments:{action:'project.apply',reviewId:randomUUID()}},'denied');await vi.waitFor(()=>expect(JSON.stringify(f.answer.mock.calls)).toContain('READ_ONLY_MUTATION_DENIED'));expect(execute).toHaveBeenCalledOnce();
    f.notify('turn/completed',{turn:{id:'turn-1',status:'completed'}});await f.runtime.execute(f.command('turn',{mode:'code',text:'apply approved plan'}));
    f.notify('item/tool/call',{tool:'workspace',threadId:'thread-1',arguments:{action:'project.apply',reviewId:randomUUID()}},'write');await vi.waitFor(()=>expect(events(f.runtime.packets()).some(e=>e.kind==='approval'&&e.data.method==='workspace')).toBe(true));expect(execute).toHaveBeenCalledOnce();
    const approval=events(f.runtime.packets()).find(e=>e.kind==='approval'&&e.data.method==='workspace');await f.runtime.execute(f.command('approval',{approvalId:approval.data.id,accept:true}));expect(execute).toHaveBeenCalledTimes(2);await f.runtime.execute(f.command('approval',{approvalId:approval.data.id,accept:true}));expect(execute).toHaveBeenCalledTimes(2);
  });
});

describe('Git reviews use real repository state',()=>{
  it('requires explicit files/message, detects edits after review and rejects staged unrelated files',async()=>{
    const dir=await directory();await git(dir,['init']);await git(dir,['config','user.email','test@example.test']);await git(dir,['config','user.name','Test']);await writeFile(path.join(dir,'app.js'),'initial\n');await git(dir,['add','app.js']);await git(dir,['commit','-m','initial']);await writeFile(path.join(dir,'app.js'),'changed\n');
    const review=await prepareGit(dir,'commit',['app.js'],'fix: minor');expect(review.diff).toContain('+changed');expect(review.snapshot).toBe(await gitSnapshot(dir));await writeFile(path.join(dir,'app.js'),'changed again\n');expect(review.snapshot).not.toBe(await gitSnapshot(dir));
    await git(dir,['add','app.js']);await expect(prepareGit(dir,'commit',['app.js'],'fix')).rejects.toThrow('INDEX_ALREADY_STAGED');
  });
  it('rejects private files, path traversal and symlinks in reviewed files',async()=>{
    expect(safeGitFile('../.env')).toBe(false);expect(safeGitFile('.env.production')).toBe(false);expect(safeGitFile('cookies.json')).toBe(false);expect(safeGitFile('app/service.js')).toBe(true);
    const dir=await directory();await git(dir,['init']);await git(dir,['config','user.email','test@example.test']);await git(dir,['config','user.name','Test']);await writeFile(path.join(dir,'a'),'a');await git(dir,['add','a']);await git(dir,['commit','-m','initial']);await symlink(path.join(dir,'a'),path.join(dir,'link'));await expect(prepareGit(dir,'commit',['link'],'fix')).rejects.toThrow('UNSUPPORTED_GIT_FILE');
  });
});

class MemoryMiniStore implements MiniStore {
  rows=new Map<string,MiniSession>();commands=new Map<string,{fingerprint:string;status:string}>();
  async metadata(id:string,patch:{title?:string;archived?:boolean}){Object.assign(this.rows.get(id)!,patch);}
  async sessions(){return[...this.rows.values()];}async session(id:string){return this.rows.get(id);}async create(id:string,projectId:string,agentId?:string){this.rows.set(id,{id,projectId,agentId,createdAt:Date.now(),updatedAt:Date.now(),cursor:0});}
  async command(command:MiniCommand){const fingerprint=JSON.stringify(command),old=this.commands.get(command.id);if(old&&old.fingerprint!==fingerprint)throw new Error('COMMAND_ID_CONFLICT');if(!old)this.commands.set(command.id,{fingerprint,status:'dispatching'});return{fresh:!old,status:old?.status??'dispatching'};}
  async commandStatus(id:string,status:string){this.commands.get(id)!.status=status;}
  async packet(){return 0;}async packets(){return[];}async event(){return[];}
}
describe('Mini App HTTP bridge',()=>{
  async function fixture(){const store=new MemoryMiniStore(),registry=new AgentRegistry(),send=vi.fn(()=>true);registry.observe('rdp-01',{hostname:'test',platform:'win32',release:'test',uptimeSeconds:0,totalMemoryBytes:1,freeMemoryBytes:1});registry.setCapabilities('rdp-01',['mini.remote','mini.sessions']);
    const config=controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(48),TELEGRAM_OWNER_ID:owner,MINI_APP_URL:'https://mini.example.test/mini-app',TELEGRAM_BOT_TOKEN:bot});
    const {app}=createController(config);
    installMiniApp(app,config,store,{scripts:async()=>({projects:[{id:'demo',name:'Demo'}]})}as unknown as TaskStore,registry,send);cleanup.push(()=>app.close());
    const headers={origin:'https://mini.example.test'},auth=await app.inject({method:'POST',url:'/mini-api/auth',headers,payload:{initData:signed()}});return{app,store,send,registry,headers:{...headers,authorization:'Bearer '+auth.json().token}};
  }
  it('protects reads, rejects unauthorized origins and scopes state to the owner',async()=>{
    const f=await fixture();expect((await f.app.inject('/mini-api/state')).statusCode).toBe(401);expect((await f.app.inject({url:'/mini-api/state',headers:{...f.headers,origin:'https://evil.test'}})).statusCode).toBe(403);const response=await f.app.inject({url:'/mini-api/state',headers:f.headers});expect(response.statusCode).toBe(200);expect(response.json().online).toBe(true);expect(JSON.stringify(response.json())).not.toContain(bot);
  });
  it('reports an upgrade requirement instead of sending new actions to legacy Agents',async()=>{
    const f=await fixture();f.registry.setCapabilities('rdp-01',['mini.remote']);const {actorId,...command}={...base(),action:'open',surface:'terminal'};
    const response=await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload:command});expect(response.statusCode).toBe(409);expect(response.json().code).toBe('AGENT_UPGRADE_OR_CONNECTION_REQUIRED');expect(f.send).not.toHaveBeenCalled();
  });
  it('validates session naming and restore, rejects direct archive spoofing and keeps offline archive visible',async()=>{
    const f=await fixture(),id=randomUUID();await f.store.create(id,'demo','rdp-01');const url='/mini-api/sessions/'+id;
    expect((await f.app.inject({method:'POST',url,headers:{origin:'https://mini.example.test'},payload:{title:'x'}})).statusCode).toBe(401);
    expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{title:'  Investigation  '}})).statusCode).toBe(200);expect((await f.store.session(id))?.title).toBe('Investigation');
    expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{title:' '}})).statusCode).toBe(400);expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{title:'x'.repeat(121)}})).statusCode).toBe(400);
    expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{archived:true}})).statusCode).toBe(400);
    f.send.mockReturnValueOnce(false);const {actorId,...command}={...base(),sessionId:id,action:'archive'};expect((await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload:command})).statusCode).toBe(409);expect((await f.store.session(id))?.archived).not.toBe(true);
    await f.store.metadata(id,{archived:true});expect((await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload:{...command,id:randomUUID(),action:'open'}})).statusCode).toBe(409);
    expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{restore:true}})).statusCode).toBe(200);expect((await f.store.session(id))?.archived).toBe(false);
  });
  it('binds the same project ID on two Agents to different sessions and rejects packet spoofing',async()=>{
    const store=new MemoryMiniStore();store.create=async(id,projectId,agentId)=>{store.rows.set(id,{id,projectId,agentId,createdAt:0,updatedAt:0,cursor:0});};
    const registry=new AgentRegistry(),metrics={hostname:'test',platform:'linux',release:'test',uptimeSeconds:0,totalMemoryBytes:1,freeMemoryBytes:1};for(const id of ['rdp-01','vps-01']){registry.observe(id,metrics);registry.setCapabilities(id,['mini.remote','mini.sessions','mini.terminal']);}
    const config=controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(48),AGENT_CREDENTIALS:JSON.stringify({'vps-01':'b'.repeat(48)}),TELEGRAM_OWNER_ID:owner,TELEGRAM_BOT_TOKEN:bot,MINI_APP_URL:'https://mini.example.test/mini-app'});
    const {app}=createController(config),send=vi.fn((_id:string,_event:object)=>true);cleanup.push(()=>app.close());const bridge=installMiniApp(app,config,store,{scripts:async()=>({projects:[{id:'demo',name:'Demo'}]})}as unknown as TaskStore,registry,send);
    const origin={origin:'https://mini.example.test'},auth=await app.inject({method:'POST',url:'/mini-api/auth',headers:origin,payload:{initData:signed()}}),headers={...origin,authorization:'Bearer '+auth.json().token};
    const state=(await app.inject({url:'/mini-api/state',headers})).json();expect(state.projects.map((p:any)=>p.agentId)).toEqual(['rdp-01','vps-01']);
    const {actorId,...command}={...base(),action:'open',agentId:'vps-01'};expect((await app.inject({method:'POST',url:'/mini-api/command',headers,payload:command})).statusCode).toBe(200);expect(send.mock.calls[0]?.[0]).toBe('vps-01');expect((await store.session(command.sessionId))?.agentId).toBe('vps-01');
    expect((await app.inject({method:'POST',url:'/mini-api/command',headers,payload:{...command,id:randomUUID(),agentId:'rdp-01'}})).statusCode).toBe(409);
    await expect(bridge.accept({sessionId:command.sessionId,sequence:1,eventId:randomUUID(),part:0,parts:1,body:'e30='},'rdp-01')).rejects.toThrow('WORKSPACE_MISMATCH');
  });
  it('dispatches once for an identical command and rejects workspace replacement/actor spoofing',async()=>{
    const f=await fixture(),{actorId,...payload}={...base(),action:'open'};const request={method:'POST' as const,url:'/mini-api/command',headers:f.headers,payload};expect((await f.app.inject(request)).statusCode).toBe(200);expect((await f.app.inject(request)).json().replayed).toBe(false);expect(f.send).toHaveBeenCalledTimes(1);
    expect((await f.app.inject({...request,payload:{...payload,id:randomUUID(),projectId:'other'}})).statusCode).toBe(409);expect((await f.app.inject({...request,payload:{...payload,actorId:'999'}})).statusCode).toBe(400);
  });
});
