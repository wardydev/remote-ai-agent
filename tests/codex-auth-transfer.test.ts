import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,statSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {CodexAuthCache,openTransfer,sealTransfer,transferIdentity,transferKeys} from '../apps/agent/src/codex-auth-transfer.js';
import {CodexAuthCoordinator} from '../apps/agent/src/codex-auth.js';
import {ExecutionLedger} from '../apps/agent/src/ledger.js';
import {AuthRpcError,type AuthSession} from '../apps/agent/src/codex-auth-rpc.js';
import {authTerminal,type CodexAuthCommand} from '../packages/protocol/src/index.js';
const dirs:string[]=[],ledgers:ExecutionLedger[]=[],agents:CodexAuthCoordinator[]=[];
afterEach(async()=>{for(const agent of agents.splice(0))await agent.stop();for(const ledger of ledgers.splice(0))ledger.close();for(const directory of dirs.splice(0))rmSync(directory,{recursive:true,force:true});});
const cache=(account='new')=>({auth_mode:'chatgpt' as const,OPENAI_API_KEY:null,tokens:{id_token:'private-id-'+account,access_token:'private-access-'+account,refresh_token:'private-refresh-'+account,account_id:account},last_refresh:new Date().toISOString()});
const account=(id='new')=>({account:{type:'chatgpt',email:id+'@example.test',planType:'plus'},userId:id,workspaceRouting:{chatgptAccountId:id}});
function file(){const dir=mkdtempSync(path.join(os.tmpdir(),'arkad-auth-test-'));dirs.push(dir);const store=new CodexAuthCache(dir);writeFileSync(store.file,JSON.stringify(cache('old')));return store;}
const header=()=>({groupId:randomUUID(),sourceAgentId:'vps-01',targetAgentId:'rdp-01',sourceOperationId:randomUUID(),operationId:randomUUID(),expiresAt:new Date(Date.now()+600000).toISOString()});
function recipient(options:{store?:'file'|'keyring';mismatch?:boolean;unavailable?:boolean}={}){
 const store=file(),ledger=new ExecutionLedger(':memory:');ledgers.push(ledger);const calls:string[]=[];
 const session=():AuthSession=>({credentialStore:options.store??'file',async start(onIdentity){onIdentity({pid:999,parentPid:1,createdAt:'test',executable:'/codex'});},async close(){calls.push('close');},async waitLogin(){throw new Error('no browser login on recipient');},async request(method){calls.push(method);if(method==='account/read')return account(options.mismatch?'wrong':store.read().tokens.account_id);if(method==='account/rateLimits/read'){if(options.unavailable)throw new AuthRpcError('NETWORK');return {rateLimits:{primary:{usedPercent:10}}};}throw new Error('unexpected request');}});
 const agent=new CodexAuthCoordinator(ledger,'recipient-secret',{agentId:'rdp-01',cache:store,session,quiesceUsage:async()=>true});agents.push(agent);
 const context=header(),command:CodexAuthCommand={id:context.operationId,actorId:'123',action:'receive',expiresAt:context.expiresAt,transfer:{groupId:context.groupId,sourceAgentId:context.sourceAgentId}};
 const finish=async()=>{await vi.waitFor(()=>expect(authTerminal(ledger.authOperation(command.id)?.progress.status??'')).toBe(true));return ledger.authOperation(command.id)!.progress;};
 return {store,ledger,agent,context,command,finish,calls};
}
describe('encrypted account transfer',()=>{
 it('seals credentials only to the intended ephemeral recipient and binds routing/expiry',()=>{
  const pair=transferKeys(),bundle=sealTransfer(header(),pair.publicKey,cache(),transferIdentity(account()));
  expect(openTransfer(bundle,pair.privateKey).cache.tokens).toEqual(cache().tokens);
  expect(JSON.stringify(bundle)).not.toContain('private-access');expect(JSON.stringify(bundle)).not.toContain('example.test');
  expect(()=>openTransfer(bundle,transferKeys().privateKey)).toThrow('TRANSFER_FAILED');
  for(const change of [{operationId:randomUUID()},{groupId:randomUUID()},{targetAgentId:'other'},{sourceAgentId:'other'},{sourceOperationId:randomUUID()},{expiresAt:new Date(Date.now()+100000).toISOString()},{data:bundle.data.slice(0,-4)+'AAAA'}])expect(()=>openTransfer({...bundle,...change},pair.privateKey)).toThrow('TRANSFER_FAILED');
  expect(()=>openTransfer({...bundle,expiresAt:new Date(Date.now()-1).toISOString()},pair.privateKey)).toThrow('TRANSFER_EXPIRED');
 });
 it('rejects API keys, incomplete caches and oversized credential bundles',()=>{
  const pair=transferKeys();expect(()=>sealTransfer(header(),pair.publicKey,{OPENAI_API_KEY:'sk-private'},'id')).toThrow();
  expect(()=>sealTransfer(header(),pair.publicKey,{...cache(),tokens:{access_token:'alone'}},'id')).toThrow();
  expect(()=>sealTransfer(header(),pair.publicKey,{...cache(),tokens:{...cache().tokens,access_token:'x'.repeat(15000)}},'id')).toThrow();
 });
 it('atomically installs private credentials, rolls back exactly its own write and preserves a concurrent refresh',async()=>{
  const store=file(),original=readFileSync(store.file,'utf8');const rollback=await store.replace(cache());expect(store.read().tokens.account_id).toBe('new');if(process.platform!=='win32')expect(statSync(store.file).mode&0o777).toBe(0o600);
  await rollback();expect(readFileSync(store.file,'utf8')).toBe(original);
  const undo=await store.replace(cache());writeFileSync(store.file,JSON.stringify(cache('refreshed')));await expect(undo()).rejects.toThrow('IDENTITY_CHANGED');expect(store.read().tokens.account_id).toBe('refreshed');
 });
 it('installs and verifies the same identity with no login/logout and no credential journaling',async()=>{
  const f=recipient();f.agent.execute(f.command);await vi.waitFor(()=>expect(f.agent.transferOffer()).toBeDefined());expect(f.agent.busy()).toBe(true);expect(f.store.read().tokens.account_id).toBe('old');
  const bundle=sealTransfer(f.context,f.agent.transferOffer()!.publicKey,cache(),transferIdentity(account()));f.agent.acceptTransfer(bundle);f.agent.acceptTransfer(bundle);
  const result=await f.finish();expect(result.status).toBe('succeeded');expect(result.state.accountMasked).toBe('n***@e***.test');expect(f.store.read().tokens.account_id).toBe('new');expect(f.calls).not.toContain('account/logout');expect(f.calls).not.toContain('account/login/start');
  const journal=JSON.stringify(f.ledger.authOperations());expect(journal).not.toContain('private-access');expect(journal).not.toContain('example.test');expect(journal).not.toContain(bundle.data);
  f.agent.execute(f.command);expect(f.agent.transferOffer()).toBeUndefined();
 });
 it('rolls back a mismatched imported identity without logging out either shared session',async()=>{
  const f=recipient({mismatch:true});f.agent.execute(f.command);await vi.waitFor(()=>expect(f.agent.transferOffer()).toBeDefined());f.agent.acceptTransfer(sealTransfer(f.context,f.agent.transferOffer()!.publicKey,cache(),transferIdentity(account())));
  const result=await f.finish();expect(result.status).toBe('failed');expect(result.code).toBe('IDENTITY_CHANGED');expect(f.store.read().tokens.account_id).toBe('old');expect(f.calls).not.toContain('account/logout');
 });
 it('does not claim imported credentials work when the provider cannot verify them',async()=>{
  const f=recipient({unavailable:true});f.agent.execute(f.command);await vi.waitFor(()=>expect(f.agent.transferOffer()).toBeDefined());f.agent.acceptTransfer(sealTransfer(f.context,f.agent.transferOffer()!.publicKey,cache(),transferIdentity(account())));
  const result=await f.finish();expect(result.status).toBe('failed');expect(result.code).toBe('NETWORK');expect(f.store.read().tokens.account_id).toBe('old');
 });
 it('authorizes once on the source, exports after its process closes and verifies the recipient',async()=>{
  const receiver=recipient(),store=file(),ledger=new ExecutionLedger(':memory:');ledgers.push(ledger);let current:string|null='old',complete:()=>void=()=>{};const calls:string[]=[];
  const source=new CodexAuthCoordinator(ledger,'different-source-secret',{agentId:'vps-01',cache:store,quiesceUsage:async()=>true,session:()=>({credentialStore:'file',async start(onIdentity){onIdentity({pid:998,parentPid:1,createdAt:'source',executable:'/codex'});},async request(method){calls.push(method);if(method==='account/read')return current?account(current):{account:null};if(method==='account/logout'){current=null;return {};}if(method==='account/login/start')return {type:'chatgptDeviceCode',loginId:'login',verificationUrl:'https://auth.openai.com/codex/device',userCode:'123456'};if(method==='account/rateLimits/read')return {rateLimits:{primary:{usedPercent:5}}};throw new Error('unexpected');},async waitLogin(){await new Promise<void>(resolve=>{complete=()=>{current='new';writeFileSync(store.file,JSON.stringify(cache()));resolve();};});},async close(){calls.push('close');}})});agents.push(source);
  receiver.agent.execute(receiver.command);await vi.waitFor(()=>expect(receiver.agent.transferOffer()).toBeDefined());
  const sourceCommand:CodexAuthCommand={id:receiver.context.sourceOperationId,actorId:'123',action:'switch',expiresAt:receiver.context.expiresAt,transfer:{groupId:receiver.context.groupId,sourceAgentId:'vps-01',targets:[{agentId:'rdp-01',operationId:receiver.command.id,publicKey:receiver.agent.transferOffer()!.publicKey}]}};
  source.execute(sourceCommand);await vi.waitFor(()=>expect(source.challenge()?.userCode).toBe('123456'));complete();
  await vi.waitFor(()=>expect(ledger.authOperation(sourceCommand.id)?.progress.status).toBe('succeeded'));expect(calls.filter(c=>c==='account/login/start')).toHaveLength(1);expect(calls.at(-1)).toBe('close');expect(source.busy()).toBe(true);
  const [bundle]=source.transferBundles();receiver.agent.acceptTransfer(bundle!);expect((await receiver.finish()).status).toBe('succeeded');expect(source.state().fingerprint).not.toBe(receiver.agent.state().fingerprint);
  source.releaseTransfer(sourceCommand.id);await vi.waitFor(()=>expect(source.busy()).toBe(false));expect(JSON.stringify(ledger.authOperations())).not.toContain('private-refresh');
 });
 it('rejects keyring storage before installing anything',async()=>{
  const f=recipient({store:'keyring'});f.agent.execute(f.command);expect((await f.finish()).code).toBe('CREDENTIAL_STORE');expect(f.agent.transferOffer()).toBeUndefined();expect(f.store.read().tokens.account_id).toBe('old');
 });
 it('cancels a pending receiver without changing its existing account and ignores wrong routing',async()=>{
  const f=recipient();f.agent.execute(f.command);await vi.waitFor(()=>expect(f.agent.transferOffer()).toBeDefined());const offer=f.agent.transferOffer()!;
  f.agent.acceptTransfer(sealTransfer({...f.context,groupId:randomUUID()},offer.publicKey,cache(),transferIdentity(account())));await new Promise(resolve=>setTimeout(resolve,150));expect(f.store.read().tokens.account_id).toBe('old');
  f.agent.cancel(f.command.id,'other');expect(f.agent.transferOffer()).toBeDefined();f.agent.cancel(f.command.id,'123');expect((await f.finish()).status).toBe('cancelled');expect(f.store.read().tokens.account_id).toBe('old');
 });
});
