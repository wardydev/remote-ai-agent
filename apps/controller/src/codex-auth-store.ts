import type { Pool,PoolConnection,RowDataPacket } from 'mysql2/promise';
import { authTerminal,codexAuthCommandSchema,codexAuthProgressSchema,codexAuthStateSchema,type CodexAuthCommand,type CodexAuthProgress,type CodexAuthState } from '@remote/protocol';
export interface AuthOperationRecord{command:CodexAuthCommand;status:CodexAuthProgress['status'];sequence:number;code?:CodexAuthProgress['code'];result?:CodexAuthProgress;cancelRequested:boolean;createdAt:number}
export interface AuthStore{
 state(agentId:string):Promise<{state?:CodexAuthState;activeOperationId?:string}>;
 operations(agentId:string,actorId:string):Promise<AuthOperationRecord[]>;
 get(agentId:string,actorId:string,id:string):Promise<AuthOperationRecord|undefined>;
 create(agentId:string,command:CodexAuthCommand):Promise<AuthOperationRecord>;
 claim(agentId:string,actorId:string):Promise<CodexAuthCommand|undefined>;
 deliveryUnknown(agentId:string,id:string):Promise<void>;
 progress(agentId:string,progress:CodexAuthProgress):Promise<boolean>;
 snapshot(agentId:string,state:CodexAuthState,notFound:string[],observedAt:number):Promise<void>;
 cancel(agentId:string,actorId:string,id:string):Promise<boolean>;
}
const decode=(value:unknown)=>typeof value==='string'?JSON.parse(value):value;
function operation(row:RowDataPacket):AuthOperationRecord{return {command:codexAuthCommandSchema.parse({id:row.id,actorId:row.actor_id,action:row.action,...(row.transfer_json?{transfer:decode(row.transfer_json)}:{}),expiresAt:new Date(Number(row.expires_at)).toISOString()}),status:row.status,sequence:Number(row.sequence),code:row.code??undefined,result:row.result_json?codexAuthProgressSchema.parse(decode(row.result_json)):undefined,cancelRequested:!!row.cancel_requested,createdAt:Number(row.created_at)};}
export class MySqlCodexAuthStore implements AuthStore{
 constructor(private readonly pool:Pool){}
 private async tx<T>(fn:(connection:PoolConnection)=>Promise<T>):Promise<T>{const c=await this.pool.getConnection();try{await c.beginTransaction();const value=await fn(c);await c.commit();return value;}catch(error){await c.rollback();throw error;}finally{c.release();}}
 private async audit(c:PoolConnection,actor:string,id:string,action:string,outcome:string){await c.execute('INSERT INTO raa_audit_logs(actor_id,task_id,action,outcome,created_at,codex_auth_operation_id) VALUES(?,NULL,?,?,?,?)',[actor,'codex.auth.'+action,outcome,Date.now(),id]);}
 async state(agentId:string){const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT state_json,active_operation_id FROM raa_codex_auth_state WHERE agent_id=?',[agentId]);return {state:rows[0]?.state_json?codexAuthStateSchema.parse(decode(rows[0].state_json)):undefined,activeOperationId:rows[0]?.active_operation_id??undefined};}
 async operations(agentId:string,actorId:string){const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_codex_auth_operations WHERE agent_id=? AND actor_id=? ORDER BY created_at DESC LIMIT 20',[agentId,actorId]);return rows.map(operation);}
 async get(agentId:string,actorId:string,id:string){const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_codex_auth_operations WHERE agent_id=? AND actor_id=? AND id=?',[agentId,actorId,id]);return rows[0]?operation(rows[0]):undefined;}
 async create(agentId:string,input:CodexAuthCommand):Promise<AuthOperationRecord>{
  const command=codexAuthCommandSchema.parse(input);
  return this.tx(async c=>{
   const [agents]=await c.execute<RowDataPacket[]>('SELECT id FROM raa_agents WHERE id=? FOR UPDATE',[agentId]);if(!agents.length)throw new Error('AGENT_OFFLINE');
   const [existing]=await c.execute<RowDataPacket[]>('SELECT * FROM raa_codex_auth_operations WHERE id=?',[command.id]);
   if(existing[0]){if(existing[0].agent_id!==agentId||existing[0].actor_id!==command.actorId||existing[0].action!==command.action||JSON.stringify(operation(existing[0]).command.transfer)!==JSON.stringify(command.transfer))throw new Error('REQUEST_CONFLICT');return operation(existing[0]);}
   await c.execute("INSERT IGNORE INTO raa_codex_auth_state(agent_id,updated_at) VALUES(?,?)",[agentId,Date.now()]);
   const [states]=await c.execute<RowDataPacket[]>('SELECT active_operation_id FROM raa_codex_auth_state WHERE agent_id=? FOR UPDATE',[agentId]);
   const [tasks]=await c.execute<RowDataPacket[]>("SELECT id FROM raa_tasks WHERE agent_id=? AND action IN ('analyze','plan','code','script-plan','verify') AND status IN ('queued','dispatched','accepted','running','unknown') LIMIT 1",[agentId]);
   if(states[0]?.active_operation_id||tasks.length)throw new Error('CODEX_BUSY');
   const now=Date.now();await c.execute("INSERT INTO raa_codex_auth_operations(id,agent_id,actor_id,action,status,expires_at,created_at,updated_at,transfer_json) VALUES(?,?,?,?,'pending',?,?,?,?)",[command.id,agentId,command.actorId,command.action,Date.parse(command.expiresAt),now,now,command.transfer?JSON.stringify(command.transfer):null]);
   await c.execute('UPDATE raa_codex_auth_state SET active_operation_id=?,updated_at=? WHERE agent_id=?',[command.id,now,agentId]);
   await this.audit(c,command.actorId,command.id,command.action,'pending');return {command,status:'pending',sequence:0,cancelRequested:false,createdAt:now};
  });
 }
 async claim(agentId:string,actorId:string){return this.tx(async c=>{
  await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE',[agentId]);
  const [rows]=await c.execute<RowDataPacket[]>("SELECT * FROM raa_codex_auth_operations WHERE agent_id=? AND actor_id=? AND status='pending' ORDER BY created_at LIMIT 1 FOR UPDATE",[agentId,actorId]);if(!rows[0])return;
  const row=operation(rows[0]);if(Date.parse(row.command.expiresAt)<=Date.now()||row.cancelRequested){await c.execute('UPDATE raa_codex_auth_operations SET status=?,code=?,finished_at=?,updated_at=? WHERE id=?',[row.cancelRequested?'cancelled':'expired',row.cancelRequested?'CANCELLED':'LOGIN_EXPIRED',Date.now(),Date.now(),row.command.id]);await c.execute('UPDATE raa_codex_auth_state SET active_operation_id=NULL WHERE agent_id=? AND active_operation_id=?',[agentId,row.command.id]);return;}
  await c.execute("UPDATE raa_codex_auth_operations SET status='preparing',updated_at=? WHERE id=?",[Date.now(),row.command.id]);return row.command;
 });}
 async deliveryUnknown(agentId:string,id:string){await this.pool.execute("UPDATE raa_codex_auth_operations SET status='unknown',updated_at=? WHERE agent_id=? AND id=? AND sequence=0 AND status='preparing'",[Date.now(),agentId,id]);}
 private async saveState(c:PoolConnection,agentId:string,state:CodexAuthState,observedAt:number):Promise<void>{
  const safe=codexAuthStateSchema.parse(state);
  await c.execute('INSERT IGNORE INTO raa_codex_auth_state(agent_id,updated_at) VALUES(?,?)',[agentId,Date.now()]);
  await c.execute('UPDATE raa_codex_auth_state SET auth_generation=?,status=?,readiness=?,account_masked=?,account_fingerprint=?,plan_type=?,checked_at=?,state_json=?,last_observed_at=?,updated_at=? WHERE agent_id=? AND last_observed_at<=?',[
   safe.generation,safe.status,safe.readiness,safe.accountMasked??null,safe.fingerprint??null,safe.plan??null,Date.parse(safe.checkedAt),JSON.stringify(safe),observedAt,Date.now(),agentId,observedAt]);
 }
 async progress(agentId:string,input:CodexAuthProgress):Promise<boolean>{const event=codexAuthProgressSchema.parse(input);return this.tx(async c=>{
  await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE',[agentId]);
  const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM raa_codex_auth_operations WHERE id=? AND agent_id=? AND actor_id=? FOR UPDATE',[event.command.id,agentId,event.command.actorId]);if(!rows[0])return false;
  const previous=operation(rows[0]);if(previous.command.action!==event.command.action||previous.command.expiresAt!==event.command.expiresAt||JSON.stringify(previous.command.transfer)!==JSON.stringify(event.command.transfer))return false;
  if(event.sequence<=previous.sequence||authTerminal(previous.status))return true;
  const [states]=await c.execute<RowDataPacket[]>('SELECT active_operation_id FROM raa_codex_auth_state WHERE agent_id=? FOR UPDATE',[agentId]);
  await c.execute('UPDATE raa_codex_auth_operations SET status=?,sequence=?,code=?,result_json=?,before_fingerprint=COALESCE(before_fingerprint,?),after_fingerprint=?,updated_at=?,finished_at=? WHERE id=?',[
   event.status,event.sequence,event.code,JSON.stringify(event),event.status==='preparing'||event.status==='logging_out'?event.state.fingerprint??null:null,event.state.fingerprint??null,Date.now(),authTerminal(event.status)?Date.now():null,event.command.id]);
  if(states[0]?.active_operation_id===event.command.id){await this.saveState(c,agentId,event.state,Date.parse(event.observedAt));if(authTerminal(event.status))await c.execute('UPDATE raa_codex_auth_state SET active_operation_id=NULL WHERE agent_id=?',[agentId]);}
  await this.audit(c,event.command.actorId,event.command.id,event.command.action,event.status);return true;
 });}
 async snapshot(agentId:string,state:CodexAuthState,notFound:string[],observedAt:number){await this.tx(async c=>{
  await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE',[agentId]);await this.saveState(c,agentId,state,observedAt);
  for(const id of notFound){const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM raa_codex_auth_operations WHERE id=? AND agent_id=? FOR UPDATE',[id,agentId]);if(!rows[0]||authTerminal(rows[0].status))continue;
   // A missing journal cannot distinguish never received from a replaced/lost
   // data directory after side effects. Keep the reservation for local recovery.
   await c.execute("UPDATE raa_codex_auth_operations SET status='unknown',code='LEDGER_LOST',updated_at=? WHERE id=?",[Date.now(),id]);
  }
 });}
 async cancel(agentId:string,actorId:string,id:string){return this.tx(async c=>{const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM raa_codex_auth_operations WHERE id=? AND agent_id=? AND actor_id=? FOR UPDATE',[id,agentId,actorId]);if(!rows[0]||authTerminal(rows[0].status))return false;await c.execute('UPDATE raa_codex_auth_operations SET cancel_requested=TRUE,updated_at=? WHERE id=?',[Date.now(),id]);await this.audit(c,actorId,id,'cancel','requested');return true;});}
}
