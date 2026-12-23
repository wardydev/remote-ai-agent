import {z} from 'zod';
import {resourceId,scriptDefinitionSchema,stopPlan,taskPayloadSchema} from '@remote/protocol';
import type {FastifyInstance} from 'fastify';
import type {TaskService} from './tasks.js';
import type {TaskRecord,TaskStore} from './task-store.js';
import type {RegistryManagement,TelemetryCache} from './registry-management.js';

// Explicit operator-reviewed notification targets only. No discovery or command input.
export const notificationTargetSchema=z.object({agentId:resourceId,projectId:resourceId,
 scriptId:resourceId,name:z.string().trim().min(2).max(80),
 entrypoint:scriptDefinitionSchema.innerType().shape.entrypoint.refine(v=>/\.php$/i.test(v))}).strict();
export const notificationTargetsSchema=z.array(notificationTargetSchema).max(32).superRefine((rows,ctx)=>{
 const keys=rows.map(r=>[r.agentId,r.projectId,r.scriptId].join('/'));
 if(new Set(keys).size!==keys.length)ctx.addIssue({code:'custom',message:'Duplicate notification target'});
});
type Target=z.infer<typeof notificationTargetSchema>;
export class NotificationServices{
 readonly targets:Target[];
 constructor(targets:unknown,readonly actor:string,readonly store:TaskStore,
  readonly tasks:Map<string,TaskService>,readonly registries:Map<string,RegistryManagement>,
  readonly telemetry:Map<string,TelemetryCache>){this.targets=notificationTargetsSchema.parse(targets);}
 private target(input:{agentId:string;projectId:string;scriptId:string}){
  const row=this.targets.find(t=>t.agentId===input.agentId&&t.projectId===input.projectId&&t.scriptId===input.scriptId);
  if(!row||!this.tasks.has(row.agentId))throw new Error('NOTIFICATION_NOT_CONFIGURED');return row;
 }
 private async registered(target:Target){
  const snapshot=await this.store.scripts(target.agentId),project=snapshot?.projects.find(p=>p.id===target.projectId),script=project?.scripts.find(s=>s.id===target.scriptId);
  if(!snapshot||!script||script.enabled===false||script.runtime!=='php'||script.entrypoint!==target.entrypoint||script.dependsOn?.length)throw new Error('NOTIFICATION_REGISTRY_MISMATCH');
  // Never allow stop/restart to cascade into unrelated services.
  if(stopPlan(snapshot,target.projectId,target.scriptId).length!==1)throw new Error('NOTIFICATION_DEPENDENCY_CONFLICT');
  return snapshot;
 }
 private publicTask(task:TaskRecord){return{id:task.id,agentId:task.agentId,projectId:task.payload.projectId,scriptId:task.payload.scriptId,action:task.payload.action,status:task.status,sequence:task.sequence,expiresAt:task.expiresAt,result:task.result?{code:task.result.code,processStatus:task.result.processStatus,pid:task.result.pid,text:task.result.text}:undefined};}
 async list(){return Promise.all(this.targets.filter(t=>this.tasks.has(t.agentId)).map(async target=>{
  const snapshot=await this.store.scripts(target.agentId),script=snapshot?.projects.find(p=>p.id===target.projectId)?.scripts.find(s=>s.id===target.scriptId),online=this.tasks.get(target.agentId)!.online();
  let ready=false;try{await this.registered(target);ready=true;}catch{}
  const observed=snapshot?this.telemetry.get(target.agentId)?.snapshot(snapshot.configRevision,online).find(r=>r.key===target.projectId+'/'+target.scriptId):undefined;
  return{...target,online,registered:!!script,ready,registryWritable:this.registries.get(target.agentId)?.available()??false,
   observation:observed?{stale:observed.stale,observedAt:observed.observedAt,processStatus:observed.result.processStatus,pid:observed.result.pid,code:observed.result.code}:null};
 }));}
 async register(input:{agentId:string;projectId:string;scriptId:string;requestId:string;confirmed:boolean}){
  if(!input.confirmed)throw new Error('CONFIRMATION_REQUIRED');const target=this.target(input),registry=this.registries.get(target.agentId);
  if(!registry?.available())throw new Error('AGENT_OFFLINE');const snapshot=await this.store.scripts(target.agentId);
  const project=snapshot?.projects.find(p=>p.id===target.projectId);if(!snapshot||!project)throw new Error('UNKNOWN_PROJECT');
  if(project.scripts.some(s=>s.id===target.scriptId))throw new Error('NOTIFICATION_ALREADY_REGISTERED');
  return registry.request({id:input.requestId,actorId:this.actor,baseRevision:snapshot.configRevision,projectId:target.projectId,
   definition:{id:target.scriptId,name:target.name,runtime:'php',entrypoint:target.entrypoint,dependsOn:[],quietAfterSeconds:900,enabled:true}});
 }
 async action(input:{agentId:string;projectId:string;scriptId:string;action:'start'|'stop'|'restart'|'status'|'logs';requestId:string;confirmed:boolean}){
  const target=this.target(input);if(['start','stop','restart'].includes(input.action)&&!input.confirmed)throw new Error('CONFIRMATION_REQUIRED');
  const key='notification:'+this.actor+':'+input.requestId;
  const old=await this.store.requestTask?.(this.actor,key);
  if(old){this.match(old,input);return this.publicTask(old);}
  if(!this.tasks.get(target.agentId)!.online())throw new Error('AGENT_OFFLINE');const snapshot=await this.registered(target);
  const task=await this.store.create(this.actor,target.agentId,taskPayloadSchema.parse({action:input.action,projectId:target.projectId,scriptId:target.scriptId,configRevision:snapshot.configRevision,lines:50,...(['stop','restart'].includes(input.action)?{plan:[target.scriptId]}:{})}),key);
  this.match(task,input);return this.publicTask(task);
 }
 private match(task:TaskRecord,input:{agentId:string;projectId:string;scriptId:string;action:string}){
  if(task.actorId!==this.actor||task.agentId!==input.agentId||task.payload.projectId!==input.projectId||task.payload.scriptId!==input.scriptId||task.payload.action!==input.action)throw new Error('REQUEST_CONFLICT');
 }
 async receipt(requestId:string){const task=await this.store.requestTask?.(this.actor,'notification:'+this.actor+':'+requestId);if(!task)return null;this.target({agentId:task.agentId,projectId:task.payload.projectId,scriptId:task.payload.scriptId});return this.publicTask(task);}
 async change(id:string){for(const agent of new Set(this.targets.map(t=>t.agentId))){const row=this.store.registryChange?await this.store.registryChange(agent,this.actor,id):(await this.store.registryChanges?.(agent,this.actor))?.find(r=>r.request.id===id);if(row){this.target({agentId:agent,projectId:row.request.projectId,scriptId:row.request.definition.id});return{id:row.request.id,status:row.status,result:row.result};}}return null;}
}
export function installNotificationRoutes(app:FastifyInstance,prefix:string,service:NotificationServices){
 const target=z.object({agentId:resourceId,projectId:resourceId,scriptId:resourceId,requestId:z.string().uuid(),confirmed:z.boolean().default(false)});
 const safe=(fn:(req:any)=>Promise<unknown>)=>async(req:any,reply:any)=>{try{return await fn(req);}catch(e){const code=e instanceof z.ZodError?'INVALID_INPUT':e instanceof Error&&/^(NOTIFICATION_[A-Z_]+|CONFIRMATION_REQUIRED|AGENT_OFFLINE|UNKNOWN_PROJECT|REQUEST_CONFLICT|REGISTRY_UPDATING|REGISTRY_CHANGED|REVISION_CHANGED|BUSY|AGENT_REGISTRY_UNAVAILABLE|UNAUTHORIZED)$/.test(e.message)?e.message:'SERVICE_UNAVAILABLE';return reply.code(code==='SERVICE_UNAVAILABLE'?503:409).send({code});}};
 app.get(prefix,safe(async()=>({services:await service.list()})));
 app.post(prefix+'/register',safe(req=>service.register(target.strict().parse(req.body))));
 app.post(prefix+'/actions',safe(req=>service.action(target.extend({action:z.enum(['start','stop','restart','status','logs'])}).strict().parse(req.body))));
 app.get(prefix+'/requests/:id',safe(async req=>({task:await service.receipt(z.string().uuid().parse(req.params.id))})));
 app.get(prefix+'/registrations/:id',safe(async req=>({change:await service.change(z.string().uuid().parse(req.params.id))})));
}
