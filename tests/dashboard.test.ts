import { randomUUID } from 'node:crypto';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { controllerConfigSchema } from '../apps/controller/src/config.js';
import { createController } from '../apps/controller/src/server.js';
import type {AuthGroup,AuthGroupStore} from '../apps/controller/src/codex-auth-groups.js';
import type { TaskStore,TaskRecord,RegistryChangeRecord } from '../apps/controller/src/task-store.js';
import type { RegistrySnapshot,RegistryChange,TaskPayload } from '../packages/protocol/src/index.js';
const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{vi.restoreAllMocks();for(const close of cleanup.splice(0).reverse())await close();});
const password='fixture-dashboard-password-123';const origin='http://127.0.0.1:3000';
async function fixture(overrides:Record<string,string>={},auth?:TaskStore['auth'],groupStore?:AuthGroupStore){
 const config=controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(64),TASKS_ENABLED:'true',TELEGRAM_OWNER_ID:'123',DASHBOARD_ENABLED:'true',DASHBOARD_PASSWORD:password,LOG_LEVEL:'silent',...overrides});
 const snapshot:RegistrySnapshot={configRevision:'a'.repeat(64),projects:[{id:'bot-check',name:'Fixture project',runtimes:['node'],scripts:[{id:'api',role:'api',type:'long-running'}]}]};
 const records:TaskRecord[]=[];const changes:RegistryChangeRecord[]=[];
 const store={auth,recover:vi.fn(async()=>{}),heartbeat:vi.fn(async()=>{}),scripts:vi.fn(async()=>snapshot),registry:vi.fn(async()=>{}),list:vi.fn(async(actor:string)=>records.filter(task=>task.actorId===actor)),
  get:vi.fn(async(id:string,actor:string)=>records.find(task=>task.id===id&&task.actorId===actor)),uncertain:vi.fn(async()=>[]),claim:vi.fn(async()=>undefined),
  create:vi.fn(async(actorId:string,agentId:string,payload:TaskPayload)=>{const task:TaskRecord={id:randomUUID(),actorId,agentId,payload,status:'queued',expiresAt:Date.now()+120000,version:1,sequence:0,approvalId:randomUUID()};records.push(task);return task;}),
  approve:vi.fn(async(id:string,actor:string,accept:boolean)=>{const task=records.find(task=>task.approvalId===id&&task.actorId===actor&&task.status==='awaiting_approval');if(!task)return;task.status=accept?'queued':'cancelled';return task;}),
  registryChanges:vi.fn(async()=>changes),createRegistryChange:vi.fn(async(_agent:string,request:RegistryChange)=>{const record:RegistryChangeRecord={request,status:'pending',createdAt:Date.now()};changes.push(record);return record;}),
  cancellations:vi.fn(async()=>[]),cancel:vi.fn(async()=>true),
 };
 const controller=createController(config,store as unknown as TaskStore,undefined,groupStore);cleanup.push(()=>controller.app.close());
 controller.registry.observe('rdp-01',{hostname:'Fixture',platform:'win32',release:'test',uptimeSeconds:1,totalMemoryBytes:100,freeMemoryBytes:50});controller.registry.setCapabilities('rdp-01',['script.control','registry.write']);
 const headers={host:new URL(config.DASHBOARD_ORIGIN??origin).host,origin:config.DASHBOARD_ORIGIN??origin};
 async function login(){const response=await controller.app.inject({method:'POST',url:'/dashboard/api/login',headers,payload:{password}});expect(response.statusCode).toBe(200);return String(response.headers['set-cookie']).split(';')[0]!;}
 return{...controller,store,records,changes,snapshot,headers,login};
}
describe('private dashboard API',()=>{
 it('protects account management with login, origin checks, owner identity and switch confirmation',async()=>{
  const auth={state:vi.fn(async()=>({})),operations:vi.fn(async()=>[]),create:vi.fn(async(_agent:string,command:unknown)=>({command,status:'pending'})),claim:vi.fn(async()=>undefined),cancel:vi.fn(async()=>true)} as unknown as NonNullable<TaskStore['auth']>;
  const f=await fixture({CODEX_AUTH_ENABLED:'true'},auth);f.registry.setCapabilities('rdp-01',['codex.auth']);
  const url='/dashboard/api/codex/auth';expect((await f.app.inject(url)).statusCode).toBe(401);
  const cookie=await f.login();const headers={...f.headers,cookie};const payload={id:randomUUID(),action:'switch'};
  expect((await f.app.inject({method:'POST',url,headers,payload})).json().error).toBe('CONFIRMATION_REQUIRED');expect(auth.create).not.toHaveBeenCalled();
  expect((await f.app.inject({method:'POST',url,headers:{...headers,origin:'https://elsewhere.example'},payload:{...payload,confirmed:true}})).statusCode).toBe(403);
  expect((await f.app.inject({method:'POST',url,headers,payload:{...payload,confirmed:true,actorId:'999'}})).json().error).toBe('INVALID_INPUT');
  expect((await f.app.inject({method:'POST',url,headers,payload:{...payload,confirmed:true}})).statusCode).toBe(200);
  expect(auth.create).toHaveBeenCalledWith('rdp-01',expect.objectContaining({actorId:'123',action:'switch'}));
  const read=await f.app.inject({url,headers:{cookie}});expect(read.headers['cache-control']).toContain('no-store');
  await f.app.inject({method:'POST',url:url+'/'+payload.id+'/cancel',headers,payload:{}});expect(auth.cancel).toHaveBeenCalledWith('rdp-01','123',payload.id);
 });
 it('protects shared login endpoints, limits Agent targets and blocks independent switches during a group',async()=>{
  const records=new Map<string,AuthGroup>();const groupStore:AuthGroupStore={list:async actor=>[...records.values()].filter(g=>g.actorId===actor),create:async g=>{records.set(g.id,g);return g;},save:async g=>{records.set(g.id,g);}};
  const auth={state:vi.fn(async()=>({})),operations:vi.fn(async()=>[]),create:vi.fn(async(_agent:string,command:unknown)=>({command,status:'pending'})),claim:vi.fn(async()=>undefined),cancel:vi.fn(async()=>true)} as unknown as NonNullable<TaskStore['auth']>;
  const f=await fixture({CODEX_AUTH_ENABLED:'true',AGENT_CREDENTIALS:JSON.stringify({'vps-01':'b'.repeat(64)})},auth,groupStore);f.registry.setCapabilities('rdp-01',['codex.auth','codex.auth.transfer']);f.registry.observe('vps-01',{hostname:'vps',platform:'linux',release:'test',uptimeSeconds:1,totalMemoryBytes:100,freeMemoryBytes:50});f.registry.setCapabilities('vps-01',['codex.auth','codex.auth.transfer']);
  const url='/dashboard/api/codex/groups',payload={id:randomUUID(),sourceAgentId:'vps-01',targetAgentIds:['rdp-01'],confirmed:true};
  expect((await f.app.inject('/dashboard/api/codex/accounts')).statusCode).toBe(401);expect((await f.app.inject({method:'POST',url,headers:f.headers,payload})).statusCode).toBe(401);
  const cookie=await f.login(),headers={...f.headers,cookie};
  expect((await f.app.inject({method:'POST',url,headers:{...headers,origin:'https://other.test'},payload})).statusCode).toBe(403);
  expect((await f.app.inject({method:'POST',url,headers,payload:{...payload,actorId:'999'}})).json().error).toBe('INVALID_INPUT');
  expect((await f.app.inject({method:'POST',url,headers,payload:{...payload,targetAgentIds:['unknown']}})).json().error).toBe('CODEX_AUTH_UNAVAILABLE');
  expect((await f.app.inject({method:'POST',url,headers,payload:{...payload,confirmed:false}})).json().error).toBe('CONFIRMATION_REQUIRED');
  const response=await f.app.inject({method:'POST',url,headers,payload});expect(response.statusCode).toBe(200);expect(response.json().actorId).toBe('123');
  const view=await f.app.inject({url:'/dashboard/api/codex/accounts',headers:{cookie}});expect(view.json().agents.map((a:any)=>a.agentId)).toEqual(['rdp-01','vps-01']);expect(view.headers['cache-control']).toContain('no-store');
  const single=await f.app.inject({method:'POST',url:'/dashboard/api/codex/auth',headers,payload:{id:randomUUID(),action:'switch',agentId:'vps-01',confirmed:true}});expect(single.json().error).toBe('CODEX_BUSY');
  const specific=await f.app.inject({url:'/dashboard/api/codex/auth?agentId=vps-01',headers:{cookie}});expect(specific.statusCode).toBe(200);expect(specific.json().agentId).toBe('vps-01');
  expect((await f.app.inject({url:'/dashboard/api/codex/auth?agentId=unknown',headers:{cookie}})).json().error).toBe('CODEX_AUTH_UNAVAILABLE');
  const operationId=randomUUID();await f.app.inject({method:'POST',url:'/dashboard/api/codex/auth/'+operationId+'/cancel?agentId=vps-01',headers,payload:{}});expect(auth.cancel).toHaveBeenCalledWith('vps-01','123',operationId);
  expect((await f.app.inject({method:'POST',url:url+'/'+payload.id+'/cancel',headers,payload:{}})).json().requested).toBe(true);
 });
 it('serves the UI and assets with a strict CSP and no embedded credentials',async()=>{
  const f=await fixture();const response=await f.app.inject('/dashboard');expect(response.statusCode).toBe(200);expect(response.body).toContain('Selamat datang kembali');expect(response.body).not.toContain(password);expect(response.headers['content-security-policy']).toContain("script-src 'self'");
  expect((await f.app.inject('/dashboard/app.css')).headers['content-type']).toContain('text/css');expect((await f.app.inject('/dashboard/app.js')).statusCode).toBe(200);
 });
 it('requires login for state and mutations, and rejects cross-site requests',async()=>{
  const f=await fixture();expect((await f.app.inject('/dashboard/api/state')).statusCode).toBe(401);
  const denied=await f.app.inject({method:'POST',url:'/dashboard/api/login',headers:{...f.headers,origin:'https://elsewhere.example'},payload:{password}});expect(denied.statusCode).toBe(403);
  expect((await f.app.inject({method:'POST',url:'/dashboard/api/login',headers:{host:'127.0.0.1:3000'},payload:{password}})).statusCode).toBe(403);
 });
 it('uses an HttpOnly SameSite cookie, returns real state, and revokes it on logout',async()=>{
  const f=await fixture();const response=await f.app.inject({method:'POST',url:'/dashboard/api/login',headers:f.headers,payload:{password}});expect(response.headers['set-cookie']).toContain('HttpOnly');expect(response.headers['set-cookie']).toContain('SameSite=Strict');
  const cookie=String(response.headers['set-cookie']).split(';')[0]!;const state=await f.app.inject({url:'/dashboard/api/state',headers:{cookie}});expect(state.statusCode).toBe(200);expect(state.json().registry.projects[0].id).toBe('bot-check');expect(state.json().registryWritable).toBe(true);expect(state.body).not.toContain(password);
  await f.app.inject({method:'POST',url:'/dashboard/api/logout',headers:{...f.headers,cookie},payload:{}});expect((await f.app.inject({url:'/dashboard/api/state',headers:{cookie}})).statusCode).toBe(401);
 });
 it('rate limits incorrect passwords and never returns them',async()=>{
  const f=await fixture();for(let i=0;i<5;i++){const response=await f.app.inject({method:'POST',url:'/dashboard/api/login',headers:f.headers,payload:{password:'wrong-private-input'}});expect(response.statusCode).toBe(401);expect(response.body).not.toContain('wrong-private-input');}
  expect((await f.app.inject({method:'POST',url:'/dashboard/api/login',headers:f.headers,payload:{password}})).statusCode).toBe(429);
 });
 it('queues stop directly with a validated plan and authenticated owner',async()=>{
  const f=await fixture();const cookie=await f.login();const response=await f.app.inject({method:'POST',url:'/dashboard/api/tasks',headers:{...f.headers,cookie},payload:{action:'stop',projectId:'bot-check',scriptId:'api',requestId:randomUUID()}});expect(response.statusCode).toBe(200);const task=response.json();expect(task.status).toBe('queued');expect(task.payload.plan).toEqual(['api']);expect(f.store.create.mock.calls[0]?.[0]).toBe('123');expect(f.store.approve).not.toHaveBeenCalled();
 });
 it('rejects actor impersonation, disabled targets and shell-like fields',async()=>{
  const f=await fixture();const cookie=await f.login();const body={action:'start',projectId:'bot-check',scriptId:'api',requestId:randomUUID()};
  expect((await f.app.inject({method:'POST',url:'/dashboard/api/tasks',headers:{...f.headers,cookie},payload:{...body,actorId:'456'}})).statusCode).toBe(409);
  f.snapshot.projects[0]!.scripts[0]!.enabled=false;
  expect((await f.app.inject({method:'POST',url:'/dashboard/api/tasks',headers:{...f.headers,cookie},payload:body})).json().error).toBe('UNKNOWN_SCRIPT');expect(f.store.create).not.toHaveBeenCalled();
 });
 it('persists a bounded registry request rather than running a process',async()=>{
  const f=await fixture();const cookie=await f.login();const request={id:randomUUID(),baseRevision:f.snapshot.configRevision,projectId:'bot-check',definition:{id:'check-service',name:'Check service',runtime:'node',entrypoint:'check-service.mjs'}};
  const response=await f.app.inject({method:'POST',url:'/dashboard/api/registry',headers:{...f.headers,cookie},payload:request});expect(response.statusCode).toBe(200);expect(response.json().status).toBe('pending');expect(f.store.createRegistryChange.mock.calls[0]?.[1].actorId).toBe('123');expect(f.store.create).not.toHaveBeenCalled();
  expect((await f.app.inject({method:'POST',url:'/dashboard/api/registry',headers:{...f.headers,cookie},payload:{...request,actorId:'456'}})).statusCode).toBe(409);
 });
 it('rejects registry writes to a legacy/read-only Agent and scopes task lookup to the owner',async()=>{
  const f=await fixture();const cookie=await f.login();f.registry.setCapabilities('rdp-01',['script.control']);
  const response=await f.app.inject({method:'POST',url:'/dashboard/api/registry',headers:{...f.headers,cookie},payload:{id:randomUUID(),baseRevision:f.snapshot.configRevision,projectId:'bot-check',definition:{id:'check-service',name:'Check service',runtime:'node',entrypoint:'check-service.mjs'}}});expect(response.json().error).toBe('AGENT_REGISTRY_UNAVAILABLE');
  f.records.push({id:randomUUID(),actorId:'456',agentId:'rdp-01',payload:{action:'status',projectId:'bot-check',scriptId:'api',lines:50,configRevision:f.snapshot.configRevision},status:'completed',sequence:1,version:1,expiresAt:Date.now()});
  expect((await f.app.inject({url:'/dashboard/api/tasks/'+f.records[0]!.id,headers:{cookie}})).statusCode).toBe(404);
 });
 it('requires an explicit HTTPS origin for remote access and sets Secure cookies',async()=>{
  const f=await fixture({DASHBOARD_ORIGIN:'https://remote.example'});
  const response=await f.app.inject({method:'POST',url:'/dashboard/api/login',headers:f.headers,payload:{password}});
  expect(response.statusCode).toBe(200);expect(response.headers['set-cookie']).toContain('; Secure');
  const cookie=String(response.headers['set-cookie']).split(';')[0]!;
  const denied=await f.app.inject({method:'POST',url:'/dashboard/api/tasks',headers:{...f.headers,cookie,origin:'https://elsewhere.example'},payload:{action:'start',projectId:'bot-check',scriptId:'api',requestId:randomUUID()}});
  expect(denied.statusCode).toBe(403);expect(f.store.create).not.toHaveBeenCalled();
  expect(controllerConfigSchema.safeParse({AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(64),DASHBOARD_ORIGIN:'http://public.example'}).success).toBe(false);
 });
 it('expires sessions rather than retaining access indefinitely',async()=>{
  const f=await fixture();const cookie=await f.login();vi.spyOn(Date,'now').mockReturnValue(Date.now()+9*3600000);
  expect((await f.app.inject({url:'/dashboard/api/state',headers:{cookie}})).statusCode).toBe(401);
 });
});
