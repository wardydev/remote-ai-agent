import {randomUUID} from 'node:crypto';
import {workspaceRequestSchema,type WorkspaceRequest,type WorkspaceResult} from '@remote/protocol';
import type {Pool} from 'mysql2/promise';
/** RPC IDs are bound to the authenticated Agent; a different Agent cannot finish a request. */
export class WorkspaceService {
 private pending=new Map<string,{agentId:string;resolve:(v:WorkspaceResult)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>;metadata?:{projectId:string;profile?:{id:string;name:string;origin:string;credentialId:string;expiresAt:string};connectionId?:string}}>();
 constructor(private actor:string,private ready:(id:string)=>boolean,private send:(id:string,event:object)=>boolean,private pool?:Pool){}
 async request(agentId:string,operation:WorkspaceRequest['operation']):Promise<WorkspaceResult>{
  if(!this.ready(agentId)||this.pending.size>=8)throw new Error('WORKSPACE_AGENT_UNAVAILABLE');
  const request=workspaceRequestSchema.parse({id:randomUUID(),actorId:this.actor,expiresAt:Date.now()+300000,operation});
  if(this.pool)await this.pool.execute('INSERT INTO raa_workspace_operations(id,actor_id,agent_id,action,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',[request.id,this.actor,agentId,operation.action,'dispatching',Date.now(),Date.now()]);
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{this.pending.delete(request.id);void this.audit(request.id,'unknown').catch(()=>{});reject(new Error('WORKSPACE_OUTCOME_UNKNOWN'));},operation.action==='site.apply'?270000:150000);timer.unref();
   this.pending.set(request.id,{agentId,resolve,reject,timer,...(['backend.put','backend.delete'].includes(operation.action)&&'projectId'in operation?{metadata:{projectId:operation.projectId,...('profile'in operation?{profile:operation.profile}:{}),...('connectionId'in operation?{connectionId:operation.connectionId}:{})}}:{})});
   if(!this.send(agentId,{version:1,messageId:randomUUID(),agentId,timestamp:new Date().toISOString(),type:'workspace.request',payload:request})){
    clearTimeout(timer);this.pending.delete(request.id);void this.audit(request.id,'not_dispatched').catch(()=>{});reject(new Error('AGENT_OFFLINE_NO_RETRY'));
   }
  });
 }
 private async audit(id:string,status:string,code?:string){if(this.pool)await this.pool.execute('UPDATE raa_workspace_operations SET status=?,result_code=?,updated_at=? WHERE id=?',[status,code??null,Date.now(),id]);}
 async result(agentId:string,value:WorkspaceResult){const pending=this.pending.get(value.id);if(!pending||pending.agentId!==agentId)return;
  if(this.pool&&value.ok&&pending.metadata){const {projectId,profile,connectionId}=pending.metadata;if(profile)await this.pool.execute('INSERT INTO raa_backend_connections VALUES(?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),origin=VALUES(origin),credential_id=VALUES(credential_id),expires_at=VALUES(expires_at),updated_at=VALUES(updated_at)',[this.actor,agentId,projectId,profile.id,profile.name,profile.origin,profile.credentialId,Date.parse(profile.expiresAt),Date.now()]);else if(connectionId)await this.pool.execute('DELETE FROM raa_backend_connections WHERE actor_id=? AND agent_id=? AND project_id=? AND connection_id=?',[this.actor,agentId,projectId,connectionId]);}
  await this.audit(value.id,value.ok?'completed':'failed',value.code);
  clearTimeout(pending.timer);this.pending.delete(value.id);pending.resolve(value);
 }
 close(){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error('WORKSPACE_OUTCOME_UNKNOWN'));}this.pending.clear();}
}
