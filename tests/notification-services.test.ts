import {once} from 'node:events';
import {WebSocket} from 'ws';
import {randomUUID} from 'node:crypto';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {controllerConfigSchema} from '../apps/controller/src/config.js';
import {createController} from '../apps/controller/src/server.js';
import type {TaskRecord,TaskStore,RegistryChangeRecord} from '../apps/controller/src/task-store.js';
import type {RegistrySnapshot,TaskPayload,RegistryChange} from '../packages/protocol/src/index.js';
const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
const target={agentId:'vps-01',projectId:'notifications',scriptId:'crm-notif',name:'CRM notifications',entrypoint:'crm-notif.php'};
const origin='http://127.0.0.1:3000';
async function fixture(){
 const config=controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(48),AGENT_CREDENTIALS:JSON.stringify({'vps-01':'b'.repeat(48)}),TASKS_ENABLED:'true',DASHBOARD_ENABLED:'true',DASHBOARD_PASSWORD:'notification-fixture-password',TELEGRAM_OWNER_ID:'123',NOTIFICATION_SERVICES:JSON.stringify([target,{...target,agentId:'rdp-01'}]),LOG_LEVEL:'silent'});
 const snapshots=new Map<string,RegistrySnapshot>(['rdp-01','vps-01'].map(id=>[id,{configRevision:(id==='rdp-01'?'a':'b').repeat(64),projects:[{id:'notifications',name:'Notifications',scripts:[{id:'crm-notif',type:'long-running',runtime:'php',entrypoint:'crm-notif.php',dependsOn:[]}]}]}]));
 const records=new Map<string,TaskRecord>(),changes:RegistryChangeRecord[]=[];
 const store={recover:async()=>{},scripts:async(id:string)=>snapshots.get(id),requestTask:async(actor:string,key:string)=>{const t=records.get(key);return t?.actorId===actor?t:undefined;},
  create:vi.fn(async(actorId:string,agentId:string,payload:TaskPayload,key:string)=>{let row=records.get(key);if(!row){row={id:randomUUID(),actorId,agentId,payload,status:'queued',expiresAt:Date.now()+120000,sequence:0,version:1};records.set(key,row);}return row;}),
  registryChanges:async(agent:string,actor:string)=>changes.filter(r=>r.request.actorId===actor&&(r as any).agentId===agent),
  createRegistryChange:vi.fn(async(agentId:string,request:RegistryChange)=>{const row={agentId,request,status:'pending' as const,createdAt:Date.now()};changes.push(row);return row;}),
  registryResult:vi.fn(async()=>{}),list:async()=>[],heartbeat:async()=>{},uncertain:async()=>[],claim:async()=>undefined,cancellations:async()=>[]};
 const controller=createController(config,store as unknown as TaskStore);cleanup.push(()=>controller.app.close());
 for(const id of ['rdp-01','vps-01']){controller.registry.observe(id,{hostname:id,platform:'test',release:'test',uptimeSeconds:1,totalMemoryBytes:10,freeMemoryBytes:5});controller.registry.setCapabilities(id,['script.control','registry.write','script.telemetry']);}
 const auth=await controller.app.inject({method:'POST',url:'/dashboard/api/login',headers:{origin,host:'127.0.0.1:3000'},payload:{password:config.DASHBOARD_PASSWORD}});
 const headers={origin,host:'127.0.0.1:3000',cookie:String(auth.headers['set-cookie']).split(';')[0]!};
 const post=(route:string,payload:Record<string,unknown>,extra:Record<string,string>={})=>controller.app.inject({method:'POST',url:'/dashboard/api/notifications/'+route,headers:{...headers,...extra},payload});
 return{...controller,store,snapshots,records,changes,headers,post};
}
describe('notification service controls',()=>{
 it('validates explicit PHP targets, relative paths and duplicate identities',()=>{
  const env={AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(48)};
  for(const row of [{...target,entrypoint:'../worker.php'},{...target,entrypoint:'worker.js'},{...target,command:'php anything.php'}])expect(controllerConfigSchema.safeParse({...env,NOTIFICATION_SERVICES:JSON.stringify([row])}).success).toBe(false);
  expect(controllerConfigSchema.safeParse({...env,NOTIFICATION_SERVICES:JSON.stringify([target,target])}).success).toBe(false);
 });
 it('requires login and approved origin for control endpoints',async()=>{
  const f=await fixture();expect((await f.app.inject('/dashboard/api/notifications')).statusCode).toBe(401);
  const input={...target,requestId:randomUUID(),action:'start',confirmed:true};delete(input as any).entrypoint;delete(input as any).name;
  expect((await f.post('actions',input,{origin:'https://evil.test'})).statusCode).toBe(403);expect(f.store.create).not.toHaveBeenCalled();
 });
 it('routes to the selected Agent and reuses the durable request after lost response or disconnect',async()=>{
  const f=await fixture(),{name,entrypoint,...binding}=target,requestId=randomUUID(),input={...binding,requestId,action:'start',confirmed:true};
  const first=await f.post('actions',input);expect(first.statusCode).toBe(200);expect(first.json().agentId).toBe('vps-01');expect(f.store.create.mock.calls[0]?.[2].configRevision).toBe('b'.repeat(64));
  f.registry.disconnect('vps-01');const repeated=await f.post('actions',input);expect(repeated.json().id).toBe(first.json().id);expect(f.store.create).toHaveBeenCalledTimes(1);
  const receipt=await f.app.inject({url:'/dashboard/api/notifications/requests/'+requestId,headers:f.headers});expect(receipt.json().task.id).toBe(first.json().id);
  const conflict=await f.post('actions',{...input,action:'restart'});expect(conflict.json().code).toBe('REQUEST_CONFLICT');
 });
 it('refuses missing confirmation, arbitrary targets, command injection and offline dispatch',async()=>{
  const f=await fixture(),{name,entrypoint,...binding}=target,input={...binding,requestId:randomUUID(),action:'restart'};
  expect((await f.post('actions',input)).json().code).toBe('CONFIRMATION_REQUIRED');
  expect((await f.post('actions',{...input,confirmed:true,scriptId:'other'})).json().code).toBe('NOTIFICATION_NOT_CONFIGURED');
  expect((await f.post('actions',{...input,confirmed:true,command:'php other.php'})).json().code).toBe('INVALID_INPUT');
  f.registry.disconnect('vps-01');expect((await f.post('actions',{...input,confirmed:true})).json().code).toBe('AGENT_OFFLINE');expect(f.store.create).not.toHaveBeenCalled();
 });
 it('rejects registry substitution and dependency cascades before creating any task',async()=>{
  const f=await fixture(),snapshot=f.snapshots.get('vps-01')!,script=snapshot.projects[0]!.scripts[0]!,{name,entrypoint,...binding}=target,input={...binding,requestId:randomUUID(),action:'stop',confirmed:true};
  script.entrypoint='other.php';expect((await f.post('actions',input)).json().code).toBe('NOTIFICATION_REGISTRY_MISMATCH');script.entrypoint=target.entrypoint;
  snapshot.projects[0]!.scripts.push({id:'unrelated',type:'long-running',dependsOn:['crm-notif']});expect((await f.post('actions',input)).json().code).toBe('NOTIFICATION_DEPENDENCY_CONFLICT');expect(f.store.create).not.toHaveBeenCalled();
 });
 it('queues explicit registration on the target Agent without starting the script',async()=>{
  const f=await fixture();f.snapshots.get('vps-01')!.projects[0]!.scripts=[];
  const {name,entrypoint,...binding}=target,id=randomUUID();const response=await f.post('register',{...binding,requestId:id,confirmed:true});expect(response.statusCode).toBe(200);
  expect(f.store.createRegistryChange).toHaveBeenCalledWith('vps-01',expect.objectContaining({actorId:'123',definition:expect.objectContaining({runtime:'php',entrypoint:'crm-notif.php',dependsOn:[]})}));expect(f.store.create).not.toHaveBeenCalled();
  expect((await f.app.inject({url:'/dashboard/api/notifications/registrations/'+id,headers:f.headers})).json().change.status).toBe('pending');
 });
 it('dispatches registration to a secondary Agent and isolates its result and telemetry over a real WebSocket',async()=>{
  const f=await fixture(),address=await f.app.listen({host:'127.0.0.1',port:0});
  const ws=new WebSocket(address.replace('http:','ws:')+'/agent',{headers:{authorization:'Bearer '+'b'.repeat(48),'x-agent-id':'vps-01'}});cleanup.push(async()=>{ws.terminate();});await once(ws,'open');
  const send=(type:string,payload:unknown)=>ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:'vps-01',timestamp:new Date().toISOString(),type,payload}));
  const messages:any[]=[];ws.on('message',bytes=>messages.push(JSON.parse(bytes.toString())));
  send('agent.register',{agentVersion:'0.1.0',metrics:{hostname:'test',platform:'linux',release:'test',uptimeSeconds:1,totalMemoryBytes:10,freeMemoryBytes:5},capabilities:['script.control','registry.write','script.telemetry']});
  await expect.poll(()=>messages.some(e=>e.type==='agent.registered')).toBe(true);
  f.snapshots.get('vps-01')!.projects[0]!.scripts=[];
  const {name,entrypoint,...binding}=target,id=randomUUID();expect((await f.post('register',{...binding,requestId:id,confirmed:true})).statusCode).toBe(200);
  await expect.poll(()=>messages.some(e=>e.type==='registry.change'&&e.payload.id===id),{timeout:4000}).toBe(true);
  const result={id,status:'applied',code:'APPLIED',configRevision:'b'.repeat(64)};send('registry.result',result);
  await expect.poll(()=>f.store.registryResult.mock.calls.length).toBe(1);expect(f.store.registryResult).toHaveBeenCalledWith('vps-01',result);
  f.telemetry.accept({configRevision:'a'.repeat(64),observedAt:new Date().toISOString(),scripts:[{projectId:'notifications',scriptId:'crm-notif',result:{code:'STOPPED',processStatus:'stopped'}}]});
  send('script.telemetry',{configRevision:'b'.repeat(64),observedAt:new Date().toISOString(),scripts:[{projectId:'notifications',scriptId:'crm-notif',result:{code:'STATUS',processStatus:'running',pid:90001,text:'private-log-not-in-list'}}]});
  await expect.poll(async()=>{const r=await f.app.inject({url:'/dashboard/api/notifications',headers:f.headers});return r.json().services.find((s:any)=>s.agentId==='vps-01').observation?.processStatus;}).toBe('running');
  const r=await f.app.inject({url:'/dashboard/api/notifications',headers:f.headers});expect(r.json().services.find((s:any)=>s.agentId==='rdp-01').observation.processStatus).toBe('stopped');expect(r.body).not.toContain('private-log-not-in-list');
 });
 it('keeps status unavailable until telemetry confirms it and does not expose raw log text in listing',async()=>{
  const f=await fixture();const response=await f.app.inject({url:'/dashboard/api/notifications',headers:f.headers});expect(response.json().services).toHaveLength(2);expect(response.json().services[0].observation).toBeNull();
  const {name,entrypoint,...binding}=target;for(const action of ['status','logs']){const result=await f.post('actions',{...binding,requestId:randomUUID(),action});expect(result.statusCode).toBe(200);expect(result.json().action).toBe(action);}
 });
});
