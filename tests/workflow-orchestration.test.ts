import { describe,expect,it,vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { needsApproval,payloadHash,type TaskPayload,type Proposal } from '../packages/protocol/src/index.js';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import { TaskService } from '../apps/controller/src/tasks.js';
import type { TaskStore,TaskRecord } from '../apps/controller/src/task-store.js';
import { CredentialService } from '../apps/controller/src/credentials.js';
function fixture(){
 const proposal:Proposal={id:randomUUID(),hash:'b'.repeat(64),baseCommit:'c'.repeat(40),expiresAt:new Date(Date.now()+1800000).toISOString(),summary:'Ubah operator setelah identifikasi; uji hasil penjumlahan',files:['sum.cjs']};
 const parent:TaskRecord={id:randomUUID(),actorId:'123',agentId:'rdp-01',payload:{action:'plan',projectId:'demo',scriptId:'api',lines:50,configRevision:'a'.repeat(64)},status:'completed',expiresAt:Date.now()+60000,sequence:3,version:2,result:{code:'PLAN_READY',proposal}};
 const agents=new AgentRegistry();agents.observe('rdp-01',{hostname:'test',platform:'win32',release:'test',uptimeSeconds:1,totalMemoryBytes:1,freeMemoryBytes:1});agents.setCapabilities('rdp-01',['script.control','code.workflow','service.testing']);
 const registry={configRevision:'a'.repeat(64),projects:[{id:'demo',name:'Demo',analysisEnabled:true,codingEnabled:true,scripts:[{id:'api',type:'long-running'}],serviceTests:[{id:'service-a',name:'Service A',scriptId:'api',method:'GET',url:'http://127.0.0.1:4567/check-a',effect:'Dapat mengubah status database'}]}]};
 const store={get:vi.fn(async(_id:string,actor:string)=>actor==='123'?parent:undefined),scripts:vi.fn(async()=>registry),create:vi.fn(async(_actor:string,_agent:string,payload:TaskPayload)=>({...parent,id:randomUUID(),payload,status:needsApproval(payload.action)?'awaiting_approval':'queued',approvalId:randomUUID()})),approve:vi.fn()};
 const send=vi.fn(()=>true);const tasks=new TaskService(store as unknown as TaskStore,agents,'rdp-01','test-secret',send,'123');
 return{tasks,store,parent,proposal,registry,agents,send};
}
describe('plan, coding and test approval orchestration',()=>{
 it('creates an awaiting-approval coding task with exact plan/hash/owner/revision binding',async()=>{
  const f=fixture();const task=await f.tasks.prepareWorkflow('123',f.parent.id,'code');expect(task.status).toBe('awaiting_approval');expect(task.payload.approvedPlan).toEqual(f.proposal);expect(f.store.approve).not.toHaveBeenCalled();expect(f.send).not.toHaveBeenCalled();
  const before=payloadHash(task.payload);expect(payloadHash({...task.payload,approvedPlan:{...f.proposal,summary:'Different repair'}})).not.toBe(before);
 });
 it('does not let an unrelated actor, stale registry or expired plan create coding work',async()=>{
  const f=fixture();await expect(f.tasks.prepareWorkflow('456',f.parent.id,'code')).rejects.toThrow('UNAUTHORIZED');f.registry.configRevision='d'.repeat(64);await expect(f.tasks.prepareWorkflow('123',f.parent.id,'code')).rejects.toThrow('REGISTRY_CHANGED');f.registry.configRevision='a'.repeat(64);f.proposal.expiresAt=new Date(0).toISOString();await expect(f.tasks.prepareWorkflow('123',f.parent.id,'code')).rejects.toThrow('PLAN_UNAVAILABLE');expect(f.store.create).not.toHaveBeenCalled();
 });
 it('keeps script control direct while requiring approval for all workflow side effects',()=>{
  for(const action of ['start','stop','restart','analyze','plan'] as const)expect(needsApproval(action)).toBe(false);
  for(const action of ['code','verify','service-test','discard'] as const)expect(needsApproval(action)).toBe(true);
 });
 it('uses durable owner/project context for plain consent and refuses ambiguous plans',async()=>{
  const f=fixture();const codingPlans=vi.fn(async()=>[f.parent]);Object.assign(f.store,{codingPlans});
  f.store.approve.mockResolvedValueOnce({...f.parent,payload:{...f.parent.payload,action:'code'},status:'queued'} as never);
  expect((await f.tasks.approveCoding('123','demo','update-1'))?.status).toBe('queued');expect(codingPlans).toHaveBeenCalledWith('123','rdp-01','demo');expect(f.store.approve).toHaveBeenCalledOnce();
  codingPlans.mockResolvedValue([f.parent,{...f.parent,id:randomUUID()}]);await expect(f.tasks.approveCoding('123','demo','update-2')).rejects.toThrow('AMBIGUOUS_PLAN');expect(f.store.approve).toHaveBeenCalledOnce();
 });
 it('invalidates a held parent even when an old button references its exact task id',async()=>{
  const f=fixture();f.parent.cancelRequested=true;await expect(f.tasks.prepareWorkflow('123',f.parent.id,'code')).rejects.toThrow('PLAN_UNAVAILABLE');await expect(f.tasks.approveCoding('123','demo','update',f.parent.id)).rejects.toThrow('PLAN_UNAVAILABLE');expect(f.store.create).not.toHaveBeenCalled();
 });
 it('prepares single-use script execution only from a completed owner-bound plan',async()=>{
  const f=fixture();f.agents.setCapabilities('rdp-01',['script.control','script.oneshot']);
  f.parent.payload.action='script-plan';f.parent.result={code:'SCRIPT_PLAN_READY',scriptProposal:{id:randomUUID(),hash:'d'.repeat(64),entrypoint:'update.js',runtime:'node',executable:'C:/node.exe',mode:'single-id',ids:['1915'],summary:'Update login; may write DB',sourceHash:'e'.repeat(64),expiresAt:new Date(Date.now()+60000).toISOString(),ready:true}};
  const task=await f.tasks.prepareScriptRun('123',f.parent.id);expect(task.status).toBe('awaiting_approval');expect(task.payload.scriptProposal?.ids).toEqual(['1915']);expect(f.store.approve).not.toHaveBeenCalled();expect(f.send).not.toHaveBeenCalled();
  await expect(f.tasks.prepareScriptRun('456',f.parent.id)).rejects.toThrow('UNAUTHORIZED');f.parent.result.scriptProposal!.expiresAt=new Date(0).toISOString();await expect(f.tasks.prepareScriptRun('123',f.parent.id)).rejects.toThrow('SCRIPT_PLAN_UNAVAILABLE');
 });
 it('refuses ambiguous script context rather than choosing a random discussed file',async()=>{
  const f=fixture();const plan={id:randomUUID(),hash:'d'.repeat(64),entrypoint:'first.js',runtime:'node' as const,executable:'C:/node.exe',mode:'single-id' as const,ids:[],summary:'Use one ID',sourceHash:'e'.repeat(64),expiresAt:new Date(Date.now()+60000).toISOString(),ready:false};
  const first={...f.parent,payload:{...f.parent.payload,action:'script-plan' as const},result:{code:'SCRIPT_INFO' as const,scriptProposal:plan}};
  const second={...first,id:randomUUID(),result:{...first.result,scriptProposal:{...plan,id:randomUUID(),entrypoint:'second.js'}}};Object.assign(f.store,{scriptGuides:vi.fn(async()=>[first,second])});
  await expect(f.tasks.scriptGuide('123','demo')).rejects.toThrow('AMBIGUOUS_SCRIPT');expect(f.store.create).not.toHaveBeenCalled();
 });
 it('shows registered test target/effect and binds the credential version without its value',async()=>{
  const f=fixture();const version=randomUUID();const task=await f.tasks.serviceTest('123','demo','service-a','test-cookie',version,'update-1');expect(task.status).toBe('awaiting_approval');expect(task.payload.testDescription).toContain('Dapat mengubah status database');expect(task.payload.testDescription).toContain('http://127.0.0.1:4567/check-a');expect(task.payload.credentialVersion).toBe(version);expect(task.payload).not.toHaveProperty('cookie');
 });
 it('requires explicit Agent capabilities and never submits raw code actions through the generic API',async()=>{
  const f=fixture();await expect(f.tasks.submit('123','code','demo','api',50,'1')).rejects.toThrow('USE_WORKFLOW_COMMAND');f.agents.setCapabilities('rdp-01',['script.control']);await expect(f.tasks.prepareWorkflow('123',f.parent.id,'code')).rejects.toThrow('WORKFLOW_UNAVAILABLE');expect(f.store.create).not.toHaveBeenCalled();
 });
});
describe('ephemeral credential transport',()=>{
 it('accepts only the expected project metadata acknowledgement and keeps secrets out of task storage',async()=>{
  const f=fixture();const credentials=new CredentialService(f.tasks,'123',f.send);const id=randomUUID();const promise=credentials.request({id,action:'put',projectId:'demo',credentialId:'test-cookie',origin:'http://127.0.0.1:4567',cookie:'session=PRIVATE',expiresAt:new Date(Date.now()+60000).toISOString()});
  await vi.waitFor(()=>expect(f.send).toHaveBeenCalledOnce());credentials.result({id,ok:true,code:'OK',credentials:[{id:'test-cookie',projectId:'demo',version:randomUUID(),origin:'http://127.0.0.1:4567',expiresAt:new Date(Date.now()+60000).toISOString()}]});expect(JSON.stringify(await promise)).not.toContain('PRIVATE');expect(f.store.create).not.toHaveBeenCalled();credentials.close();
 });
});


describe('workflow redaction boundaries',()=>{
 it('removes OAuth URL codes, cookie headers and colon-form proxy credentials',async()=>{
  const {redactText}=await import('../packages/protocol/src/redact.js');
  const text='https://auth.invalid/callback?code=OAUTH-PRIVATE&state=keep\nCookie: session=COOKIE-PRIVATE; auth=ALSO-PRIVATE\nproxy.example:1234:USER-PRIVATE:PASS-PRIVATE\n{"cookies":"COOKIE-JSON-PRIVATE"}';
  const result=redactText(text);expect(result).not.toMatch(/OAUTH-PRIVATE|COOKIE-PRIVATE|ALSO-PRIVATE|USER-PRIVATE|PASS-PRIVATE|COOKIE-JSON-PRIVATE/);expect(result).toContain('state=keep');
 });
});
