import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {CodexAuthGroups,type AuthGroup,type AuthGroupStore} from '../apps/controller/src/codex-auth-groups.js';
import {CodexAuthService} from '../apps/controller/src/codex-auth-service.js';
import type {AuthStore,AuthOperationRecord} from '../apps/controller/src/codex-auth-store.js';
import {AgentRegistry} from '../apps/controller/src/agents.js';
import {UsageService} from '../apps/controller/src/usage.js';
import {transferKeys,sealTransfer} from '../apps/agent/src/codex-auth-transfer.js';
function fixture(){
 const registry=new AgentRegistry(),operations=new Map<string,AuthOperationRecord>(),groups=new Map<string,AuthGroup>();
 for(const id of ['vps-01','rdp-01']){registry.observe(id,{hostname:id,platform:'linux',release:'test',uptimeSeconds:1,totalMemoryBytes:100,freeMemoryBytes:50});registry.setCapabilities(id,['codex.auth','codex.auth.transfer']);}
 const send=vi.fn(()=>true),usage=new UsageService(registry,send);
 const auth:AuthStore={state:async agentId=>({activeOperationId:[...operations.values()].find(r=>!['succeeded','failed','cancelled','expired','interrupted'].includes(r.status)&&r.command.transfer?.sourceAgentId!==agentId)?.command.id}),operations:async()=>[],get:async(_agent,_actor,id)=>operations.get(id),create:vi.fn(async(_agent,command)=>{const previous=operations.get(command.id);if(previous)return previous;const value:AuthOperationRecord={command,status:'pending',sequence:0,cancelRequested:false,createdAt:Date.now()};operations.set(command.id,value);return value;}),claim:async()=>undefined,deliveryUnknown:async()=>{},progress:async()=>true,snapshot:async()=>{},cancel:vi.fn(async(_agent,_actor,id)=>{const op=operations.get(id);if(!op||['succeeded','failed'].includes(op.status))return false;op.cancelRequested=true;op.status='cancelled';return true;})};
 const services=new Map(['vps-01','rdp-01'].map(id=>[id,new CodexAuthService(auth,registry,id,'123',send,usage)]));
 const store:AuthGroupStore={list:async actor=>structuredClone([...groups.values()].filter(g=>g.actorId===actor)),create:async g=>{groups.set(g.id,structuredClone(g));return g;},save:async g=>{groups.set(g.id,structuredClone(g));}};
 const coordinator=new CodexAuthGroups(store,services,registry,'123',send);
 return{registry,operations,groups,send,auth,store,services,coordinator,usage};
}
async function start(f:ReturnType<typeof fixture>){const group=await f.coordinator.start(randomUUID(),'vps-01',['rdp-01'],true);await f.coordinator.tick();return group;}
async function ready(f:ReturnType<typeof fixture>,group:AuthGroup){await f.coordinator.offer('rdp-01',{groupId:group.id,operationId:group.targets[0]!.operationId,publicKey:transferKeys().publicKey});await f.coordinator.tick();}
describe('dashboard shared account orchestration',()=>{
 it('requires owner confirmation, known online upgraded Agents and unique targets before creating work',async()=>{
  const f=fixture();await expect(f.coordinator.start(randomUUID(),'vps-01',['rdp-01'],false)).rejects.toThrow('CONFIRMATION_REQUIRED');
  await expect(f.coordinator.start(randomUUID(),'vps-01',['vps-01'],true)).rejects.toThrow('REQUEST_CONFLICT');
  await expect(f.coordinator.start(randomUUID(),'vps-01',['unknown'],true)).rejects.toThrow('CODEX_AUTH_UNAVAILABLE');
  f.registry.setCapabilities('rdp-01',['codex.auth']);await expect(f.coordinator.start(randomUUID(),'vps-01',['rdp-01'],true)).rejects.toThrow('CODEX_AUTH_UNAVAILABLE');
  expect(f.groups.size).toBe(0);expect(f.auth.create).not.toHaveBeenCalled();f.usage.close();
 });
 it('prepares receivers before login and preserves request IDs after lost responses and Controller restart',async()=>{
  const f=fixture(),g=await start(f);expect(f.operations.has(g.sourceOperationId)).toBe(false);expect(f.operations.get(g.targets[0]!.operationId)?.command.action).toBe('receive');
  const restarted=new CodexAuthGroups(f.store,f.services,f.registry,'123',f.send);await restarted.offer('rdp-01',{groupId:g.id,operationId:g.targets[0]!.operationId,publicKey:transferKeys().publicKey});await restarted.tick();
  expect(f.operations.get(g.sourceOperationId)?.command.action).toBe('switch');expect(f.operations.get(g.sourceOperationId)?.command.expiresAt).toBe(f.operations.get(g.targets[0]!.operationId)?.command.expiresAt);
  await restarted.tick();expect(f.operations.size).toBe(2);const again=await restarted.start(g.id,'vps-01',['rdp-01'],true);expect(again.sourceOperationId).toBe(g.sourceOperationId);
  await expect(restarted.start(g.id,'rdp-01',['vps-01'],true)).rejects.toThrow('REQUEST_CONFLICT');f.usage.close();
 });
 it('only relays matching source bundles after verified source completion and never returns sealed credentials',async()=>{
  const f=fixture(),g=await start(f);await ready(f,g);const keys=transferKeys(),bundle=sealTransfer({groupId:g.id,sourceAgentId:'vps-01',targetAgentId:'rdp-01',sourceOperationId:g.sourceOperationId,operationId:g.targets[0]!.operationId,expiresAt:g.expiresAt},keys.publicKey,{tokens:{id_token:'private-id',access_token:'private-token',refresh_token:'private-refresh',account_id:'id'}},'identity');
  await f.coordinator.bundle('rdp-01',bundle);await f.coordinator.tick();expect(f.send.mock.calls).toHaveLength(0);
  await f.coordinator.bundle('vps-01',bundle);await f.coordinator.tick();expect(f.send.mock.calls).toHaveLength(0);
  f.operations.get(g.sourceOperationId)!.status='succeeded';await f.coordinator.tick();expect(f.send).toHaveBeenCalledWith('rdp-01',expect.objectContaining({type:'codex.auth.transfer.deliver',payload:bundle}));
  const view=JSON.stringify(await f.coordinator.view());expect(view).not.toContain(bundle.data);expect(view).not.toContain('private-token');expect(JSON.stringify([...f.groups.values()])).not.toContain(bundle.data);
  f.operations.get(g.targets[0]!.operationId)!.status='succeeded';await f.coordinator.tick();expect(f.groups.get(g.id)?.status).toBe('succeeded');expect(f.send).toHaveBeenCalledWith('vps-01',expect.objectContaining({type:'codex.auth.transfer.release'}));f.usage.close();
 });
 it('resumes delivery after Controller restart using the source resend and the existing operation IDs',async()=>{
  const f=fixture(),g=await start(f);await ready(f,g);f.operations.get(g.sourceOperationId)!.status='succeeded';
  const bundle=sealTransfer({groupId:g.id,sourceAgentId:'vps-01',targetAgentId:'rdp-01',sourceOperationId:g.sourceOperationId,operationId:g.targets[0]!.operationId,expiresAt:g.expiresAt},transferKeys().publicKey,{tokens:{id_token:'id',access_token:'access',refresh_token:'refresh',account_id:'account',oauth_provenance:{issuer:'https://auth.openai.com',client_id:'client'},login_owner_id:'owner'}},'identity');
  await f.coordinator.bundle('vps-01',bundle);const restarted=new CodexAuthGroups(f.store,f.services,f.registry,'123',f.send);
  await restarted.tick();expect(f.send).not.toHaveBeenCalled();await restarted.bundle('vps-01',bundle);await restarted.tick();
  expect(f.send).toHaveBeenCalledWith('rdp-01',expect.objectContaining({type:'codex.auth.transfer.deliver',payload:bundle}));expect(f.operations.size).toBe(2);
  f.operations.get(g.targets[0]!.operationId)!.status='succeeded';await restarted.tick();expect(f.groups.get(g.id)?.status).toBe('succeeded');expect(JSON.stringify([...f.groups.values()])).not.toContain(bundle.data);f.usage.close();
 });
 it('keeps partial success and explicitly retries only the failed receiver using the current source account',async()=>{
  const f=fixture(),g=await start(f);await ready(f,g);f.operations.get(g.sourceOperationId)!.status='succeeded';f.operations.get(g.targets[0]!.operationId)!.status='failed';await f.coordinator.tick();expect(f.groups.get(g.id)?.status).toBe('partial');
  const retry=await f.coordinator.start(randomUUID(),'vps-01',['rdp-01'],true,'share');await f.coordinator.tick();await ready(f,retry);expect(f.operations.get(retry.sourceOperationId)?.command.action).toBe('share');f.usage.close();
 });
 it('cancels before login without logging out the source and does not replay unknown operations',async()=>{
  const f=fixture(),g=await start(f);await f.coordinator.cancel(g.id);await f.coordinator.tick();await f.coordinator.tick();expect(f.operations.has(g.sourceOperationId)).toBe(false);expect(f.groups.get(g.id)?.status).toBe('cancelled');f.usage.close();
  const n=fixture(),other=await start(n);await ready(n,other);n.operations.get(other.sourceOperationId)!.status='unknown';await n.coordinator.tick();await n.coordinator.tick();expect(n.groups.get(other.id)?.status).toBe('unknown');expect(n.operations.size).toBe(2);n.usage.close();
 });
 it('reconciles removal of a configured Agent without crashing or starting another login',async()=>{
  const f=fixture(),g=await start(f);f.services.delete('rdp-01');await f.coordinator.tick();expect(f.groups.get(g.id)?.status).toBe('unknown');expect(f.operations.has(g.sourceOperationId)).toBe(false);f.usage.close();
 });
 it('expires pending work and does not begin a late browser login',async()=>{
  const f=fixture(),g=await start(f);const saved=f.groups.get(g.id)!;saved.expiresAt=new Date(Date.now()-1).toISOString();await f.coordinator.tick();expect(f.groups.get(g.id)?.status).toBe('expired');expect(f.operations.has(g.sourceOperationId)).toBe(false);f.usage.close();
 });
});
