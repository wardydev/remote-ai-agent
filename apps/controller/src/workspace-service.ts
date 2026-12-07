import {randomUUID,createHash} from 'node:crypto';
import {workspaceRequestSchema,type WorkspaceRequest,type WorkspaceResult} from '@remote/protocol';
import type {Pool,RowDataPacket,ResultSetHeader} from 'mysql2/promise';
/** RPC IDs are bound to the authenticated Agent; a different Agent cannot finish a request. */
type Receipt={id:string;agentId:string;fingerprint:string;status:string;stage:string;result?:WorkspaceResult};
export class WorkspaceService {
 private receipts=new Map<string,Receipt>();
 private beginnings=new Map<string,Promise<Receipt>>();
 private cache(row:Receipt){if(this.receipts.size>=512){const old=[...this.receipts].find(([,value])=>['completed','failed','unknown'].includes(value.status));if(old)this.receipts.delete(old[0]);}this.receipts.set(row.id,row);}
 private async saveReceipt(row:Receipt){if(this.pool)await this.pool.execute('UPDATE raa_workspace_receipts SET status=?,stage=?,result_json=?,updated_at=? WHERE id=? AND actor_id=? AND (status NOT IN (\'completed\',\'failed\') OR ? IN (\'completed\',\'failed\'))',[row.status,row.stage,row.result?JSON.stringify(row.result):null,Date.now(),row.id,this.actor,row.status]);}
 async operation(id:string):Promise<Receipt|undefined>{
  let row=this.receipts.get(id);
  if(!row&&this.pool){const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_workspace_receipts WHERE id=? AND actor_id=?',[id,this.actor]);const r=rows[0];if(r){row={id,agentId:r.agent_id,fingerprint:r.fingerprint,status:r.status,stage:r.stage,...(r.result_json?{result:typeof r.result_json==='string'?JSON.parse(r.result_json):r.result_json}:{})};
   if(['running','queued'].includes(row.status)){row.status='unknown';row.stage='controller_restarted';await this.saveReceipt(row);}this.cache(row);}}
  return row?structuredClone(row):undefined;
 }
 begin(agentId:string,operation:WorkspaceRequest['operation'],id:string):Promise<Receipt>{
  const fingerprint=createHash('sha256').update(JSON.stringify({agentId,operation})).digest('hex');
  const active=this.beginnings.get(id);if(active)return active.then(row=>{if(row.fingerprint!==fingerprint)throw new Error('OPERATION_ID_CONFLICT');return row;});
  const work=this.beginOnce(agentId,operation,id);this.beginnings.set(id,work);void work.finally(()=>this.beginnings.delete(id)).catch(()=>{});return work;
 }
 private async beginOnce(agentId:string,operation:WorkspaceRequest['operation'],id:string):Promise<Receipt>{
  if(!['project.apply','site.apply'].includes(operation.action))throw new Error('ASYNC_OPERATION_DENIED');
  const fingerprint=createHash('sha256').update(JSON.stringify({agentId,operation})).digest('hex');
  const old=await this.operation(id);if(old){if(old.fingerprint!==fingerprint||old.agentId!==agentId)throw new Error('OPERATION_ID_CONFLICT');return old;}
  if(!this.ready(agentId)||this.pending.size>=8)throw new Error('WORKSPACE_AGENT_UNAVAILABLE');
  const row:Receipt={id,agentId,fingerprint,status:'queued',stage:'dispatching'};
  if(this.pool){const [result]=await this.pool.execute<ResultSetHeader>('INSERT IGNORE INTO raa_workspace_receipts VALUES(?,?,?,?,?,?,?,?)',[id,this.actor,agentId,fingerprint,row.status,row.stage,null,Date.now()]);if(!result.affectedRows){const existing=await this.operation(id);if(!existing||existing.fingerprint!==fingerprint||existing.agentId!==agentId)throw new Error('OPERATION_ID_CONFLICT');return existing;}}
  // No await between the memory claim and dispatch; repeat POSTs only read this receipt.
  const claimed=this.receipts.get(id);if(claimed){if(claimed.fingerprint!==fingerprint)throw new Error('OPERATION_ID_CONFLICT');return structuredClone(claimed);}
  this.cache(row);
  void this.request(agentId,operation,id).then(async result=>{const finished:Receipt={...row,result,status:result.ok?'completed':'failed',stage:'finished'};await this.saveReceipt(finished);this.cache(finished);}).catch(async error=>{row.status='unknown';row.stage='outcome_unconfirmed';row.result={id,ok:false,code:error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'WORKSPACE_OUTCOME_UNKNOWN'};await this.saveReceipt(row).catch(()=>{});});
  return structuredClone(row);
 }
 async progress(agentId:string,id:string,stage:string){const row=this.receipts.get(id);if(!row||row.agentId!==agentId||!this.pending.has(id))return;row.status='running';row.stage=stage;await this.saveReceipt(row);}

 private pending=new Map<string,{agentId:string;resolve:(v:WorkspaceResult)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>;metadata?:{projectId:string;profile?:{id:string;name:string;origin:string;credentialId:string;expiresAt:string};connectionId?:string}}>();
 constructor(private actor:string,private ready:(id:string)=>boolean,private send:(id:string,event:object)=>boolean,private pool?:Pool){}
 async request(agentId:string,operation:WorkspaceRequest['operation'],id:string=randomUUID()):Promise<WorkspaceResult>{
  if(!this.ready(agentId)||this.pending.size>=8)throw new Error('WORKSPACE_AGENT_UNAVAILABLE');
  const request=workspaceRequestSchema.parse({id,actorId:this.actor,expiresAt:Date.now()+300000,operation});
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
 async result(agentId:string,value:WorkspaceResult){const pending=this.pending.get(value.id);if(!pending){const row=await this.operation(value.id);if(row&&row.agentId===agentId){row.result=value;row.status=value.ok?'completed':'failed';row.stage='finished';await this.saveReceipt(row);this.cache(row);}return;}if(pending.agentId!==agentId)return;
  if(this.pool&&value.ok&&pending.metadata){const {projectId,profile,connectionId}=pending.metadata;if(profile)await this.pool.execute('INSERT INTO raa_backend_connections VALUES(?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),origin=VALUES(origin),credential_id=VALUES(credential_id),expires_at=VALUES(expires_at),updated_at=VALUES(updated_at)',[this.actor,agentId,projectId,profile.id,profile.name,profile.origin,profile.credentialId,Date.parse(profile.expiresAt),Date.now()]);else if(connectionId)await this.pool.execute('DELETE FROM raa_backend_connections WHERE actor_id=? AND agent_id=? AND project_id=? AND connection_id=?',[this.actor,agentId,projectId,connectionId]);}
  await this.audit(value.id,value.ok?'completed':'failed',value.code);
  clearTimeout(pending.timer);this.pending.delete(value.id);pending.resolve(value);
 }
 close(){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(new Error('WORKSPACE_OUTCOME_UNKNOWN'));}this.pending.clear();}
}
