import {randomUUID} from 'node:crypto';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {authTerminal,type CodexAuthTransferOffer,type CodexAuthTransferBundle} from '@remote/protocol';
import type {CodexAuthService} from './codex-auth-service.js';
import type {AgentRegistry} from './agents.js';

export interface AuthGroup {
 id:string;actorId:string;sourceAgentId:string;mode:'switch'|'share';expiresAt:string;createdAt:number;
 status:'preparing'|'waiting_user'|'applying'|'succeeded'|'partial'|'failed'|'cancelled'|'expired'|'unknown';
 cancelRequested:boolean;sourceOperationId:string;sourceStarted:boolean;sourceStatus?:string;sourceCode?:string;
 targets:Array<{agentId:string;operationId:string;status:string;code?:string}>;
}
export const groupTerminal=(status:string)=>['succeeded','partial','failed','cancelled','expired','unknown'].includes(status);
export interface AuthGroupStore {list(actorId:string):Promise<AuthGroup[]>;create(group:AuthGroup):Promise<AuthGroup>;save(group:AuthGroup):Promise<void>}
export class MySqlAuthGroupStore implements AuthGroupStore{
 constructor(private readonly pool:Pool){}
 async list(actorId:string){const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT record_json FROM raa_codex_auth_groups WHERE actor_id=? ORDER BY created_at DESC LIMIT 20',[actorId]);return rows.map(row=>(typeof row.record_json==='string'?JSON.parse(row.record_json):row.record_json) as AuthGroup);}
 async create(group:AuthGroup){
  const connection=await this.pool.getConnection();let locked=false;
  try{const [locks]=await connection.query<RowDataPacket[]>("SELECT GET_LOCK('raa:codex:group',5) AS locked");if(Number(locks[0]?.locked)!==1)throw new Error('CODEX_BUSY');locked=true;
   const [existing]=await connection.execute<RowDataPacket[]>('SELECT record_json FROM raa_codex_auth_groups WHERE id=?',[group.id]);
   if(existing[0]){const value:AuthGroup=typeof existing[0].record_json==='string'?JSON.parse(existing[0].record_json):existing[0].record_json;
    if(value.actorId!==group.actorId||value.sourceAgentId!==group.sourceAgentId||value.mode!==group.mode||JSON.stringify(value.targets.map(t=>t.agentId))!==JSON.stringify(group.targets.map(t=>t.agentId)))throw new Error('REQUEST_CONFLICT');return value;}
   const [active]=await connection.query<RowDataPacket[]>("SELECT id FROM raa_codex_auth_groups WHERE status IN ('preparing','waiting_user','applying') LIMIT 1");if(active.length)throw new Error('CODEX_BUSY');
   await connection.execute('INSERT INTO raa_codex_auth_groups VALUES(?,?,?,?,?,?)',[group.id,group.actorId,group.status,JSON.stringify(group),group.createdAt,Date.now()]);return group;
  }finally{if(locked)await connection.query("SELECT RELEASE_LOCK('raa:codex:group')").catch(()=>{});connection.release();}
 }
 async save(group:AuthGroup){await this.pool.execute('UPDATE raa_codex_auth_groups SET status=?,record_json=?,updated_at=? WHERE id=? AND actor_id=?',[group.status,JSON.stringify(group),Date.now(),group.id,group.actorId]);}
}

// Only metadata is durable. Offers and sealed credential bundles never enter
// dashboard responses, SQL records, operation journals, or diagnostics.
export class CodexAuthGroups{
 private offers=new Map<string,CodexAuthTransferOffer>();private bundles=new Map<string,CodexAuthTransferBundle>();private running=false;private closed=false;private pruned=new Set<string>();private chain:Promise<unknown>=Promise.resolve();
 private serial<T>(fn:()=>Promise<T>):Promise<T>{const work=this.chain.then(fn);this.chain=work.catch(()=>{});return work;}
 constructor(readonly store:AuthGroupStore,private readonly services:Map<string,CodexAuthService>,private readonly agents:AgentRegistry,readonly actorId:string,private readonly send:(agentId:string,message:object)=>boolean){}
 private message(agentId:string,type:string,payload:object){return this.send(agentId,{version:1,messageId:randomUUID(),agentId,timestamp:new Date().toISOString(),type,payload});}
 async busy(){return (await this.store.list(this.actorId)).some(g=>!groupTerminal(g.status));}
 private async prune(group:AuthGroup){if(this.pruned.has(group.id))return;const released=this.message(group.sourceAgentId,'codex.auth.transfer.release',{operationId:group.sourceOperationId});for(const target of group.targets){this.offers.delete(target.operationId);this.bundles.delete(target.operationId);}if(this.pruned.size>40)this.pruned.clear();if(released)this.pruned.add(group.id);}
 async view(){return {enabled:true,agents:await Promise.all([...this.services].map(async([agentId,service])=>({agentId,transferSupported:this.agents.list().some(a=>a.id===agentId&&a.online&&a.capabilities?.includes('codex.auth.transfer')),...await service.view(true)}))),groups:await this.store.list(this.actorId)};}
 async start(id:string,sourceAgentId:string,targetIds:string[],confirmed:boolean,mode:AuthGroup['mode']='switch'){
  if(!confirmed)throw new Error('CONFIRMATION_REQUIRED');
  if(targetIds.length<1||targetIds.length>8||new Set([sourceAgentId,...targetIds]).size!==targetIds.length+1)throw new Error('REQUEST_CONFLICT');
  // Return an existing request even if a reply was lost and its Agents are busy.
  const existing=(await this.store.list(this.actorId)).find(group=>group.id===id);
  if(existing){if(existing.sourceAgentId!==sourceAgentId||existing.mode!==mode||JSON.stringify(existing.targets.map(t=>t.agentId))!==JSON.stringify(targetIds))throw new Error('REQUEST_CONFLICT');return existing;}
  for(const agentId of [sourceAgentId,...targetIds]){
   const service=this.services.get(agentId);if(!service||!service.available()||!this.agents.list().some(a=>a.id===agentId&&a.online&&a.capabilities?.includes('codex.auth.transfer')))throw new Error('CODEX_AUTH_UNAVAILABLE');
   if((await service.view()).busy)throw new Error('CODEX_BUSY');
  }
  const group:AuthGroup={id,actorId:this.actorId,sourceAgentId,mode,expiresAt:new Date(Date.now()+600000).toISOString(),createdAt:Date.now(),status:'preparing',cancelRequested:false,sourceOperationId:randomUUID(),sourceStarted:false,targets:targetIds.map(agentId=>({agentId,operationId:randomUUID(),status:'pending'}))};
  return this.store.create(group);
 }
 async offer(agentId:string,offer:CodexAuthTransferOffer){const group=(await this.store.list(this.actorId)).find(g=>g.id===offer.groupId&&!groupTerminal(g.status));if(group?.targets.some(t=>t.agentId===agentId&&t.operationId===offer.operationId)&&Date.parse(group.expiresAt)>Date.now())this.offers.set(offer.operationId,offer);}
 async bundle(agentId:string,bundle:CodexAuthTransferBundle){
  const group=(await this.store.list(this.actorId)).find(g=>g.id===bundle.groupId);
  if(group&&groupTerminal(group.status)){if(agentId===group.sourceAgentId&&bundle.sourceOperationId===group.sourceOperationId)this.message(agentId,'codex.auth.transfer.release',{operationId:group.sourceOperationId});return;}
  if(group&&group.sourceStarted&&agentId===group.sourceAgentId&&bundle.sourceAgentId===agentId&&bundle.sourceOperationId===group.sourceOperationId&&bundle.expiresAt===group.expiresAt&&Date.parse(group.expiresAt)>Date.now()&&group.targets.some(t=>t.agentId===bundle.targetAgentId&&t.operationId===bundle.operationId))this.bundles.set(bundle.operationId,bundle);
 }
 async cancel(id:string){return this.serial(async()=>{const group=(await this.store.list(this.actorId)).find(g=>g.id===id);if(!group||groupTerminal(group.status))return false;group.cancelRequested=true;await this.store.save(group);return true;});}
 async close(){this.closed=true;await this.chain;this.offers.clear();this.bundles.clear();}
 async tick(){if(this.closed||this.running)return;this.running=true;return this.serial(async()=>{try{for(const group of await this.store.list(this.actorId)){
  if(groupTerminal(group.status)){await this.prune(group);continue;}
  await this.advance(group);await this.store.save(group);
 }}finally{this.running=false;}});}
 private async advance(group:AuthGroup){
  const source=this.services.get(group.sourceAgentId);
  if(!source||group.targets.some(t=>!this.services.has(t.agentId))){group.status='unknown';group.sourceCode='UNSUPPORTED';for(const target of group.targets)await this.services.get(target.agentId)?.cancel(target.operationId);await source?.cancel(group.sourceOperationId);await this.prune(group);return;}
  let sourceOp=await source.store.get(group.sourceAgentId,this.actorId,group.sourceOperationId);
  const expired=Date.parse(group.expiresAt)<=Date.now();let failed=false;
  for(const target of group.targets){const service=this.services.get(target.agentId)!;let operation=await service.store.get(target.agentId,this.actorId,target.operationId);
   if(!operation&&target.status!=='failed'&&!group.cancelRequested&&!expired&&!group.sourceStarted){try{operation=await service.request(target.operationId,'receive',true,{expiresAt:group.expiresAt,transfer:{groupId:group.id,sourceAgentId:group.sourceAgentId}});}catch{target.status='failed';target.code=service.available()?'BUSY':'OFFLINE';failed=true;continue;}}
   if(!operation&&target.status==='failed')failed=true;
   if(!operation&&(group.cancelRequested||expired)&&target.status==='pending')target.status='cancelled';
   if(operation){target.status=operation.status;target.code=operation.code;if(['failed','expired','interrupted','unknown'].includes(operation.status))failed=true;}
  }
  if(failed&&!group.sourceStarted)group.cancelRequested=true;
  if(!group.sourceStarted&&!group.cancelRequested&&!expired&&group.targets.every(t=>this.offers.has(t.operationId))){
   // Persist intention before creation/dispatch. The stable operation UUID and
   // persisted public keys let reconciliation recover without repeating login.
   group.sourceStarted=true;await this.store.save(group);
  }
  if(group.sourceStarted&&!sourceOp&&!group.cancelRequested&&!expired){
   const offers=group.targets.map(t=>({agentId:t.agentId,operationId:t.operationId,publicKey:this.offers.get(t.operationId)?.publicKey}));
   if(offers.every(t=>t.publicKey)){try{sourceOp=await source.request(group.sourceOperationId,group.mode==='share'?'share':'switch',true,{expiresAt:group.expiresAt,transfer:{groupId:group.id,sourceAgentId:group.sourceAgentId,targets:offers as Array<{agentId:string;operationId:string;publicKey:string}>}});}catch{group.cancelRequested=true;group.sourceCode=source.available()?'BUSY':'OFFLINE';}}
  }
  if(sourceOp){group.sourceStatus=sourceOp.status;group.sourceCode=sourceOp.code;}
  const sourceStopped=!!sourceOp&&((authTerminal(sourceOp.status)&&sourceOp.status!=='succeeded')||sourceOp.status==='unknown');
  const sourceFailed=!!sourceOp&&(['failed','expired','interrupted','unknown'].includes(sourceOp.status));
  for(const target of group.targets){const service=this.services.get(target.agentId)!;
   if(group.cancelRequested||expired||sourceStopped){await service.cancel(target.operationId);}
   else if(sourceOp?.status==='succeeded'&&!authTerminal(target.status)&&target.status!=='unknown'){
    const bundle=this.bundles.get(target.operationId);if(bundle)this.message(target.agentId,'codex.auth.transfer.deliver',bundle);
   }
  }
  if((group.cancelRequested||expired)&&sourceOp&&!authTerminal(sourceOp.status))await source.cancel(group.sourceOperationId);
  if(expired){group.status=group.targets.some(t=>t.status==='succeeded')||sourceOp?.status==='succeeded'?'partial':'expired';await this.prune(group);return;}
  const settled=group.targets.every(t=>authTerminal(t.status)||t.status==='unknown')&&(!sourceOp||authTerminal(sourceOp.status)||sourceOp.status==='unknown');
  if(settled){group.status=sourceOp?.status==='succeeded'&&group.targets.every(t=>t.status==='succeeded')?'succeeded':sourceOp?.status==='succeeded'||group.targets.some(t=>t.status==='succeeded')?'partial':sourceOp?.status==='unknown'||group.targets.some(t=>t.status==='unknown')?'unknown':failed||sourceFailed||group.sourceCode&&!['OK','CANCELLED'].includes(group.sourceCode)?'failed':group.cancelRequested?'cancelled':'failed';await this.prune(group);}
  else group.status=sourceOp?.status==='waiting_user'?'waiting_user':sourceOp?.status==='succeeded'?'applying':'preparing';
 }
}
