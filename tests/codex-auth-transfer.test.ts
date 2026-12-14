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
const modernCache=(id='new')=>{const value=cache(id);return {...value,tokens:{...value.tokens,oauth_provenance:{issuer:'https://auth.openai.com',client_id:'fixture-client-id'},login_owner_id:'private-login-owner'}};};
const account=(id='new')=>({account:{type:'chatgpt',email:id+'@example.test',planType:'plus'},userId:id,workspaceRouting:{chatgptAccountId:id}});
function file(){const dir=mkdtempSync(path.join(os.tmpdir(),'arkad-auth-test-'));dirs.push(dir);const store=new CodexAuthCache(dir);writeFileSync(store.file,JSON.stringify(cache('old')));return store;}
const header=()=>({groupId:randomUUID(),sourceAgentId:'vps-01',targetAgentId:'rdp-01',sourceOperationId:randomUUID(),operationId:randomUUID(),expiresAt:new Date(Date.now()+600000).toISOString()});
function recipient(options:{store?:'file'|'keyring';mismatch?:boolean;unavailable?:boolean;agentId?:string}={}){
 const store=file(),ledgerPath=path.join(store.home,'agent.sqlite'),ledger=new ExecutionLedger(ledgerPath);ledgers.push(ledger);const calls:string[]=[];
 const session=():AuthSession=>({credentialStore:options.store??'file',async start(onIdentity){onIdentity({pid:999,parentPid:1,createdAt:'test',executable:'/codex'});},async close(){calls.push('close');},async waitLogin(){throw new Error('no browser login on recipient');},async request(method){calls.push(method);if(method==='account/read')return account(options.mismatch?'wrong':store.read().tokens.account_id);if(method==='account/rateLimits/read'){if(options.unavailable)throw new AuthRpcError('NETWORK');return {rateLimits:{primary:{usedPercent:10}}};}throw new Error('unexpected request');}});
 const agent=new CodexAuthCoordinator(ledger,'recipient-secret',{agentId:options.agentId??'rdp-01',cache:store,session,quiesceUsage:async()=>true});agents.push(agent);
 const context={...header(),targetAgentId:options.agentId??'rdp-01',sourceAgentId:options.agentId==='vps-01'?'rdp-01':'vps-01'},command:CodexAuthCommand={id:context.operationId,actorId:'123',action:'receive',expiresAt:context.expiresAt,transfer:{groupId:context.groupId,sourceAgentId:context.sourceAgentId}};
 const finish=async()=>{await vi.waitFor(()=>expect(authTerminal(ledger.authOperation(command.id)?.progress.status??'')).toBe(true));return ledger.authOperation(command.id)!.progress;};
 return {store,ledger,ledgerPath,agent,context,command,finish,calls};
}
describe('encrypted account transfer',()=>{
 it('seals credentials only to the intended ephemeral recipient and binds routing/expiry',()=>{
  const pair=transferKeys(),bundle=sealTransfer(header(),pair.publicKey,cache(),transferIdentity(account()));
  expect(openTransfer(bundle,pair.privateKey).cache.tokens).toEqual(cache().tokens);
  expect(JSON.stringify(bundle)).not.toContain('private-access');expect(JSON.stringify(bundle)).not.toContain('example.test');
  expect(()=>openTransfer(bundle,transferKeys().privateKey)).toThrow('TRANSFER_CRYPTO_FAILED');
  for(const change of [{operationId:randomUUID()},{groupId:randomUUID()},{targetAgentId:'other'},{sourceAgentId:'other'},{sourceOperationId:randomUUID()},{expiresAt:new Date(Date.now()+100000).toISOString()},{data:bundle.data.slice(0,-4)+'AAAA'}])expect(()=>openTransfer({...bundle,...change},pair.privateKey)).toThrow('TRANSFER_CRYPTO_FAILED');
  expect(()=>openTransfer({...bundle,expiresAt:new Date(Date.now()-1).toISOString()},pair.privateKey)).toThrow('TRANSFER_EXPIRED');
 });
 it('rejects API keys, incomplete caches and oversized credential bundles',()=>{
  const pair=transferKeys();expect(()=>sealTransfer(header(),pair.publicKey,{OPENAI_API_KEY:'sk-private'},'id')).toThrow();
  expect(()=>sealTransfer(header(),pair.publicKey,{...cache(),tokens:{access_token:'alone'}},'id')).toThrow();
  expect(()=>sealTransfer(header(),pair.publicKey,{...cache(),tokens:{...cache().tokens,access_token:'x'.repeat(15000)}},'id')).toThrow();
 });
 it('preserves optional metadata including null values, while rejecting malformed fields without exposing secrets',()=>{
  const pair=transferKeys();for(const metadata of [{oauth_provenance:null,login_owner_id:null},{oauth_provenance:{issuer:'https://auth.openai.com',client_id:'fixture-client'},login_owner_id:'owner-fixture'},{}]){
   const input={...cache(),tokens:{...cache().tokens,...metadata}},bundle=sealTransfer(header(),pair.publicKey,input,'identity');expect(openTransfer(bundle,pair.privateKey).cache).toEqual(input);
  }
  for(const metadata of [{oauth_provenance:'secret-invalid'},{oauth_provenance:{issuer:'x'}},{login_owner_id:123},{unrecognized:'private-secret'}]){
   try{sealTransfer(header(),pair.publicKey,{...cache(),tokens:{...cache().tokens,...metadata}},'identity');throw new Error('must reject');}catch(error){expect((error as Error).message).toBe('CACHE_FORMAT_UNSUPPORTED');expect(String(error)).not.toContain('private-secret');}
  }
 });
 it('distinguishes read, format, size and crypto errors without mutating the source cache',()=>{
  const store=file(),before=readFileSync(store.file);writeFileSync(store.file,'invalid private-token JSON');expect(()=>store.read()).toThrow('CACHE_FORMAT_UNSUPPORTED');
  writeFileSync(store.file,JSON.stringify({...cache(),tokens:{access_token:'private-token'}}));expect(()=>store.read()).toThrow('CACHE_FORMAT_UNSUPPORTED');
  writeFileSync(store.file,'x'.repeat(32001));expect(()=>store.read()).toThrow('TRANSFER_TOO_LARGE');writeFileSync(store.file,before);
  expect(()=>new CodexAuthCache(path.join(store.home,'missing')).read()).toThrow('CACHE_READ_FAILED');
  expect(()=>sealTransfer(header(),transferKeys().publicKey,{...cache(),tokens:{...cache().tokens,access_token:'x'.repeat(10000)}},'identity')).toThrow('TRANSFER_TOO_LARGE');
  expect(()=>sealTransfer(header(),'invalid-key',modernCache(),'identity')).toThrow('TRANSFER_CRYPTO_FAILED');expect(readFileSync(store.file)).toEqual(before);
 });
 it('reports a destination write failure and preserves its previous credentials',async()=>{
  const store=file(),before=readFileSync(store.file);writeFileSync(path.join(store.home,'.arkad-auth-transfer'),'blocked-directory');
  await expect(store.replace(modernCache())).rejects.toThrow('CACHE_WRITE_FAILED');expect(readFileSync(store.file)).toEqual(before);
 });
 it('reports an export format failure while keeping the verified source account signed in',async()=>{
  const store=file(),ledger=new ExecutionLedger(':memory:');ledgers.push(ledger);writeFileSync(store.file,JSON.stringify({...modernCache(),unexpected:'private-secret'}));
  const source=new CodexAuthCoordinator(ledger,'source-secret',{agentId:'rdp-01',cache:store,quiesceUsage:async()=>true,session:()=>({credentialStore:'file',async start(){},async close(){},async waitLogin(){throw new Error('no login');},async request(method){if(method==='account/read')return account();if(method==='account/rateLimits/read')return {rateLimits:{primary:{usedPercent:0}}};throw new Error('no mutation');}})});agents.push(source);
  const command:CodexAuthCommand={id:randomUUID(),actorId:'123',action:'share',expiresAt:new Date(Date.now()+60000).toISOString(),transfer:{groupId:randomUUID(),sourceAgentId:'rdp-01',targets:[{agentId:'vps-01',operationId:randomUUID(),publicKey:transferKeys().publicKey}]}};
  source.execute(command);await vi.waitFor(()=>expect(ledger.authOperation(command.id)?.progress.status).toBe('failed'));
  expect(ledger.authOperation(command.id)?.progress.code).toBe('CACHE_FORMAT_UNSUPPORTED');expect(source.state().status).toBe('signed_in');expect(source.transferBundles()).toEqual([]);expect(source.busy()).toBe(false);expect(JSON.stringify(ledger.authOperations())).not.toContain('private-secret');
 });
 it('atomically installs private credentials, rolls back exactly its own write and preserves a concurrent refresh',async()=>{
  const store=file(),original=readFileSync(store.file,'utf8');const rollback=await store.replace(cache());expect(store.read().tokens.account_id).toBe('new');if(process.platform!=='win32')expect(statSync(store.file).mode&0o777).toBe(0o600);
  await rollback();expect(readFileSync(store.file,'utf8')).toBe(original);
  const undo=await store.replace(cache());writeFileSync(store.file,JSON.stringify(cache('refreshed')));await expect(undo()).rejects.toThrow('IDENTITY_CHANGED');expect(store.read().tokens.account_id).toBe('refreshed');
 });
 it('installs and verifies the same identity with no login/logout and no credential journaling',async()=>{
  const f=recipient();f.agent.execute(f.command);await vi.waitFor(()=>expect(f.agent.transferOffer()).toBeDefined());expect(f.agent.busy()).toBe(true);expect(f.store.read().tokens.account_id).toBe('old');
  const bundle=sealTransfer(f.context,f.agent.transferOffer()!.publicKey,modernCache(),transferIdentity(account()));f.agent.acceptTransfer(bundle);f.agent.acceptTransfer(bundle);
  const result=await f.finish();expect(result.status).toBe('succeeded');expect(result.state.accountMasked).toBe('n***@e***.test');expect(f.store.read().tokens.account_id).toBe('new');expect(f.calls).not.toContain('account/logout');expect(f.calls).not.toContain('account/login/start');
  const journal=JSON.stringify(f.ledger.authOperations());expect(journal).not.toContain('private-access');expect(journal).not.toContain('example.test');expect(journal).not.toContain(bundle.data);
  f.agent.execute(f.command);expect(f.agent.transferOffer()).toBeUndefined();
 });
 it('rolls back a mismatched imported identity without logging out either shared session',async()=>{
  const f=recipient({mismatch:true});f.agent.execute(f.command);await vi.waitFor(()=>expect(f.agent.transferOffer()).toBeDefined());f.agent.acceptTransfer(sealTransfer(f.context,f.agent.transferOffer()!.publicKey,modernCache(),transferIdentity(account())));
  const result=await f.finish();expect(result.status).toBe('failed');expect(result.code).toBe('IDENTITY_CHANGED');expect(f.store.read().tokens.account_id).toBe('old');expect(f.calls).not.toContain('account/logout');
 });
 it('does not claim imported credentials work when the provider cannot verify them',async()=>{
  const f=recipient({unavailable:true});f.agent.execute(f.command);await vi.waitFor(()=>expect(f.agent.transferOffer()).toBeDefined());f.agent.acceptTransfer(sealTransfer(f.context,f.agent.transferOffer()!.publicKey,modernCache(),transferIdentity(account())));
  const result=await f.finish();expect(result.status).toBe('failed');expect(result.code).toBe('NETWORK');expect(f.store.read().tokens.account_id).toBe('old');
 });
 it.each([['rdp-01','vps-01','switch'],['vps-01','rdp-01','switch'],['rdp-01','vps-01','share'],['vps-01','rdp-01','share']]as const)('exports modern credentials from %s to %s with %s and keeps them after Agent restart',async(sourceId,targetId,action)=>{
  const receiver=recipient({agentId:targetId}),store=file(),ledger=new ExecutionLedger(':memory:');ledgers.push(ledger);let current:string|null=action==='share'?'new':'old',complete:()=>void=()=>{};const calls:string[]=[];
  const source=new CodexAuthCoordinator(ledger,'different-source-secret',{agentId:sourceId,cache:store,quiesceUsage:async()=>true,session:()=>({credentialStore:'file',async start(onIdentity){onIdentity({pid:998,parentPid:1,createdAt:'source',executable:'/codex'});},async request(method){calls.push(method);if(method==='account/read')return current?account(current):{account:null};if(method==='account/logout'){current=null;return {};}if(method==='account/login/start')return {type:'chatgptDeviceCode',loginId:'login',verificationUrl:'https://auth.openai.com/codex/device',userCode:'123456'};if(method==='account/rateLimits/read')return {rateLimits:{primary:{usedPercent:5}}};throw new Error('unexpected');},async waitLogin(){await new Promise<void>(resolve=>{complete=()=>{current='new';writeFileSync(store.file,JSON.stringify(modernCache()));resolve();};});},async close(){calls.push('close');}})});agents.push(source);
  if(action==='share')writeFileSync(store.file,JSON.stringify(modernCache()));
  receiver.agent.execute(receiver.command);await vi.waitFor(()=>expect(receiver.agent.transferOffer()).toBeDefined());
  const sourceCommand:CodexAuthCommand={id:receiver.context.sourceOperationId,actorId:'123',action,expiresAt:receiver.context.expiresAt,transfer:{groupId:receiver.context.groupId,sourceAgentId:sourceId,targets:[{agentId:targetId,operationId:receiver.command.id,publicKey:receiver.agent.transferOffer()!.publicKey}]}};
  source.execute(sourceCommand);if(action==='switch'){await vi.waitFor(()=>expect(source.challenge()?.userCode).toBe('123456'));complete();}
  await vi.waitFor(()=>expect(ledger.authOperation(sourceCommand.id)?.progress.status).toBe('succeeded'));expect(calls.filter(c=>c==='account/login/start')).toHaveLength(action==='switch'?1:0);expect(calls.at(-1)).toBe('close');expect(source.busy()).toBe(true);
  const [bundle]=source.transferBundles();receiver.agent.acceptTransfer(bundle!);expect((await receiver.finish()).status).toBe('succeeded');expect(new CodexAuthCache(receiver.store.home).read().tokens).toEqual(modernCache().tokens);
  await receiver.agent.stop();receiver.ledger.close();ledgers.splice(ledgers.indexOf(receiver.ledger),1);const reopenedLedger=new ExecutionLedger(receiver.ledgerPath);ledgers.push(reopenedLedger);expect(reopenedLedger.authOperation(receiver.command.id)?.progress.status).toBe('succeeded');const restarted=new CodexAuthCoordinator(reopenedLedger,'recipient-secret',{agentId:targetId,cache:new CodexAuthCache(receiver.store.home),quiesceUsage:async()=>true,session:()=>({credentialStore:'file',async start(){},async close(){},async waitLogin(){throw new Error('login must not be replayed');},async request(method){if(method==='account/read')return account(receiver.store.read().tokens.account_id);if(method==='account/rateLimits/read')return {rateLimits:{primary:{usedPercent:0}}};throw new Error('no mutation');}})});agents.push(restarted);const check={id:randomUUID(),actorId:'123',action:'check' as const,expiresAt:new Date(Date.now()+90000).toISOString()};restarted.execute(check);await vi.waitFor(()=>expect(reopenedLedger.authOperation(check.id)?.progress.status).toBe('succeeded'));expect(restarted.state().accountMasked).toBe('n***@e***.test');
  expect(source.state().fingerprint).not.toBe(receiver.agent.state().fingerprint);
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
