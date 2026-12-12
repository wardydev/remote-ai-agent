import { randomUUID } from 'node:crypto';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { authTerminal,codexAuthChallengeSchema,codexAuthProgressSchema,type CodexAuthCommand,type CodexAuthState } from '../packages/protocol/src/index.js';
import { ExecutionLedger } from '../apps/agent/src/ledger.js';
import { CodexAuthCoordinator,accountState } from '../apps/agent/src/codex-auth.js';
import { AuthRpcError,type AuthSession } from '../apps/agent/src/codex-auth-rpc.js';
const cleanups:Array<()=>void>=[];afterEach(()=>{cleanups.splice(0).reverse().forEach(fn=>fn());vi.restoreAllMocks();});
function fixture(initial:string|null='old@example.test'){
 const ledger=new ExecutionLedger(':memory:');cleanups.push(()=>ledger.close());let email=initial;let plan='plus';let complete:()=>void=()=>{};
 const calls:string[]=[];const sessions:AuthSession[]=[];let failStart=false;let failClose=false;let probeCode:'OK'|'RATE_LIMIT'|'CONFIGURATION'='OK';
 const factory=()=>{
  const session:AuthSession={credentialStore:'file',async start(onIdentity){onIdentity({pid:900,parentPid:1,createdAt:'fixture',executable:'/codex'});if(failStart)throw new AuthRpcError('DEVICE_LOGIN_UNAVAILABLE');},
   async request(method){calls.push(method);if(method==='account/read')return{account:email?{type:'chatgpt',email,planType:plan,accessToken:'DO_NOT_EXPORT_TOKEN'}:null,userId:email?'private-user-'+email:null,workspaceRouting:email?{chatgptAccountId:'private-workspace'}:null};
    if(method==='account/logout'){email=null;return{};}if(method==='account/login/start')return{type:'chatgptDeviceCode',loginId:'provider-login',verificationUrl:'https://auth.openai.com/codex/device',userCode:'ABCD-1234'};
    if(method==='account/rateLimits/read')return{rateLimits:{primary:{usedPercent:20}}};if(method==='account/login/cancel')return{status:'canceled'};return{};},
   async waitLogin(_id,signal){return new Promise<void>((resolve,reject)=>{complete=resolve;signal.addEventListener('abort',()=>reject(new AuthRpcError('CANCELLED')),{once:true});});},async close(){if(failClose)throw new AuthRpcError('PROCESS_UNKNOWN');}
  };sessions.push(session);return session;
 };
 const quiesce=vi.fn(async()=>true);const probe=vi.fn(async()=>probeCode);
 const auth=new CodexAuthCoordinator(ledger,'private-hmac-secret',{session:factory,quiesceUsage:quiesce,probe});
 const command=(action:CodexAuthCommand['action']):CodexAuthCommand=>({id:randomUUID(),actorId:'123',action,expiresAt:new Date(Date.now()+600000).toISOString()});
 const wait=async(cmd:CodexAuthCommand)=>{await vi.waitFor(()=>expect(authTerminal(ledger.authOperation(cmd.id)?.progress.status??'')).toBe(true));return ledger.authOperation(cmd.id)!.progress;};
 return{ledger,auth,calls,sessions,command,wait,quiesce,probe,setEmail(value:string|null){email=value;},complete(){complete();},failStart(){failStart=true;},failClose(){failClose=true;},probeCode(value:typeof probeCode){probeCode=value;}};
}
describe('Codex account coordination without real login',()=>{
 it('checks existing credentials without logout/login and never exports raw identity or tokens',async()=>{
  const f=fixture();const command=f.command('check');f.auth.execute(command);const result=await f.wait(command);
  expect(result.state.status).toBe('signed_in');expect(result.state.accountMasked).toBe('o***@e***.test');expect(result.state.readiness).toBe('unchecked');
  expect(f.calls).toEqual(['account/read','account/rateLimits/read']);expect(JSON.stringify(f.ledger.authOperations())).not.toContain('old@example.test');expect(JSON.stringify(f.ledger.authOperations())).not.toContain('DO_NOT_EXPORT_TOKEN');
 });
 it('performs explicit logout before device login, keeps codes ephemeral, and deduplicates requests',async()=>{
  const f=fixture();f.ledger.saveProcess({key:'bot-check/api',taskId:'worker',identity:{pid:100,parentPid:1,createdAt:'api',executable:'/node'},children:[],status:'running'});const process=f.ledger.process('bot-check/api');
  const command=f.command('switch');f.auth.execute(command);await vi.waitFor(()=>expect(f.auth.challenge()?.userCode).toBe('ABCD-1234'));
  expect(f.auth.busy()).toBe(true);expect(f.auth.blocksAnalysis()).toBe(true);expect(f.calls.slice(0,4)).toEqual(['account/read','account/logout','account/read','account/login/start']);
  expect(JSON.stringify(f.ledger.authOperations())).not.toContain('ABCD-1234');expect(JSON.stringify(f.ledger.authOperations())).not.toContain('verificationUrl');
  f.auth.execute(command);expect(f.sessions).toHaveLength(1);f.setEmail('new@example.test');f.complete();const result=await f.wait(command);
  expect(result.state.status).toBe('signed_in');expect(result.identityChanged).toBe(true);expect(result.state.accountMasked).toBe('n***@e***.test');expect(f.auth.challenge()).toBeUndefined();expect(f.ledger.process('bot-check/api')).toEqual(process);
  f.ledger.authAck(command.id,result.sequence);expect(f.ledger.authOutbox()).toEqual([]);
 });
 it('does not clear recovery when the same process birth is still alive with a changed executable identity',async()=>{
  const f=fixture();f.failClose();const command=f.command('check');f.auth.execute(command);await vi.waitFor(()=>expect(f.ledger.authOperation(command.id)?.progress.status).toBe('unknown'));
  const old=f.ledger.authOperation(command.id)!;expect(old.identity).toBeDefined();const stopTree=vi.fn(async()=>{});
  const auth=new CodexAuthCoordinator(f.ledger,'private-hmac-secret',{quiesceUsage:async()=>true,inspector:{list:async()=>[{...old.identity!,executable:'/canonical/new-codex'}],stopTree}});
  await auth.recover();expect(f.ledger.authOperation(command.id)?.progress.status).toBe('unknown');expect(stopTree).not.toHaveBeenCalled();
 });
 it('connect does not silently replace an already connected account',async()=>{
  const f=fixture();const command=f.command('connect');f.auth.execute(command);expect((await f.wait(command)).code).toBe('ALREADY_CONNECTED');expect(f.calls).not.toContain('account/login/start');expect(f.calls).not.toContain('account/logout');
 });
 it('identifies switching back to the same account instead of claiming a new identity',async()=>{
  const f=fixture();const command=f.command('switch');f.auth.execute(command);await vi.waitFor(()=>expect(f.auth.challenge()).toBeDefined());f.setEmail('old@example.test');f.complete();
  const result=await f.wait(command);expect(result.code).toBe('SAME_ACCOUNT');expect(result.identityChanged).toBe(false);
 });
 it('cancels only the owner login and verifies signed-out state after cancellation',async()=>{
  const f=fixture();const command=f.command('switch');f.auth.execute(command);await vi.waitFor(()=>expect(f.auth.challenge()).toBeDefined());f.auth.cancel(command.id,'456');expect(f.auth.challenge()).toBeDefined();
  f.auth.cancel(command.id,'123');const result=await f.wait(command);expect(result.status).toBe('cancelled');expect(result.state.status).toBe('signed_out');expect(f.calls).toContain('account/login/cancel');expect(f.auth.challenge()).toBeUndefined();
 });
 it('refuses account mutations while analysis is unresolved without spawning auth processes',()=>{
  const f=fixture();f.ledger.accept({id:randomUUID(),actorId:'123',expiresAt:new Date(Date.now()+10000).toISOString(),payload:{action:'analyze',projectId:'p',scriptId:'s',lines:50,configRevision:'a'.repeat(64),prompt:'fixture'}});
  const command=f.command('switch');f.auth.execute(command);expect(f.ledger.authOperation(command.id)?.progress.code).toBe('AUTH_TASK_ACTIVE');expect(f.sessions).toHaveLength(0);expect(f.calls).toEqual([]);
 });
 it('does not start a login if usage processes cannot be quiesced',async()=>{
  const f=fixture();f.quiesce.mockResolvedValue(false);const command=f.command('switch');f.auth.execute(command);expect((await f.wait(command)).code).toBe('BUSY');expect(f.sessions).toHaveLength(0);
 });
 it('keeps verified account state intact when Mini App preflight explains why switching is blocked',async()=>{
  for(const code of ['AUTH_SESSION_ACTIVE','AUTH_APPROVAL_PENDING','AUTH_TERMINAL_OPEN','AUTH_SESSION_UNCERTAIN']as const){
   const f=fixture();const check=f.command('check');f.auth.execute(check);await f.wait(check);const before=f.auth.state();const count=f.calls.length;
   f.quiesce.mockRejectedValueOnce(new AuthRpcError(code));const change=f.command('switch');f.auth.execute(change);const result=await f.wait(change);
   expect(result.status).toBe('failed');expect(result.code).toBe(code);expect(f.auth.state()).toEqual(before);expect(f.calls).toHaveLength(count);expect(f.calls).not.toContain('account/logout');
  }
 });
 it('clears summary context and changes generation after verified identity changes',async()=>{
  const f=fixture();const check=f.command('check');f.auth.execute(check);await f.wait(check);const generation=f.auth.state().generation;
  f.ledger.analysisContext('fixture','old account context');const change=f.command('switch');f.auth.execute(change);await vi.waitFor(()=>expect(f.auth.challenge()).toBeDefined());f.setEmail('new@example.test');f.complete();await f.wait(change);
  expect(f.auth.state().generation).not.toBe(generation);expect(f.ledger.analysisContext('fixture')).toBeUndefined();
 });
 it('keeps successful authentication separate from a failed/limited model test',async()=>{
  const f=fixture();const check=f.command('check');f.auth.execute(check);await f.wait(check);f.probeCode('RATE_LIMIT');
  const test=f.command('test');f.auth.execute(test);const result=await f.wait(test);expect(result.status).toBe('failed');expect(result.code).toBe('RATE_LIMIT');expect(result.state.status).toBe('signed_in');expect(result.state.readiness).toBe('limited');expect(f.calls).not.toContain('account/logout');
 });
 it('marks model readiness only after a fixed probe and identity recheck succeed',async()=>{
  const f=fixture();const test=f.command('test');f.auth.execute(test);const result=await f.wait(test);expect(result.state.readiness).toBe('ready');expect(f.probe).toHaveBeenCalledWith(expect.objectContaining({credentialStore:'file'}));
 });
 it('does not retry expired auth commands or falsely finish unverified process cleanup',async()=>{
  const f=fixture();const expired={...f.command('switch'),expiresAt:new Date(Date.now()-1).toISOString()};f.auth.execute(expired);expect(f.ledger.authOperation(expired.id)?.progress.status).toBe('expired');expect(f.sessions).toHaveLength(0);
  f.failClose();const command=f.command('check');f.auth.execute(command);await vi.waitFor(()=>expect(f.ledger.authOperation(command.id)?.progress.status).toBe('unknown'));expect(f.auth.blocksAnalysis()).toBe(true);expect(f.ledger.authOperation(command.id)?.identity?.pid).toBe(900);
 });
 it('recovers an interrupted owned process without replaying login/logout',async()=>{
  const f=fixture();const command=f.command('switch');const state=f.auth.state();f.ledger.authOperation(command.id,{ack:0,identity:{pid:900,parentPid:1,createdAt:'fixture',executable:'/codex'},progress:{command,status:'waiting_user',code:'OK',state,sequence:2,observedAt:new Date().toISOString()}});
  let alive=true;const stop=vi.fn(async()=>{alive=false;});const auth=new CodexAuthCoordinator(f.ledger,'secret',{quiesceUsage:async()=>true,session:()=>{throw new Error('must not start a login');},inspector:{list:async()=>alive?[{pid:900,parentPid:1,createdAt:'fixture',executable:'/codex'}]:[],stopTree:stop}});
  await auth.recover();expect(stop).toHaveBeenCalledOnce();expect(f.ledger.authOperation(command.id)?.progress.status).toBe('interrupted');expect(f.calls).toEqual([]);
 });
 it('rejects challenge URLs/codes and raw provider fields outside the protocol allowlist',()=>{
  const challenge={operationId:randomUUID(),actorId:'123',generation:randomUUID(),expiresAt:new Date().toISOString(),verificationUrl:'https://auth.openai.com/codex/device',userCode:'ABCD-1234'};
  expect(codexAuthChallengeSchema.safeParse({...challenge,verificationUrl:'https://evil.example/device'}).success).toBe(false);
  expect(codexAuthChallengeSchema.safeParse({...challenge,accessToken:'secret'}).success).toBe(false);
  const f=fixture();const command=f.command('check');expect(codexAuthProgressSchema.safeParse({command,status:'waiting_user',code:'OK',state:f.auth.state(),sequence:1,observedAt:new Date().toISOString(),userCode:'ABCD-1234'}).success).toBe(false);
 });
});
