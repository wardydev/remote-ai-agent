import {MySqlConversationMemory,type ConversationMemory} from './conversation-memory.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import { taskPayloadSchema, approvalSignature, canTransition, needsApproval, payloadHash, terminalStatuses,
  type RegistrySnapshot, type ScriptTask, type TaskEventPayload, type TaskPayload, type TaskResult, type TaskStatus } from '@remote/protocol';
import type { RegistryChange,RegistryChangeResult } from '@remote/protocol';
import { taskForAgent } from './task-wire.js';
import { MySqlVoiceStore,type VoiceStore } from './voice-store.js';
import { MySqlCodexAuthStore,type AuthStore } from './codex-auth-store.js';
export interface RegistryChangeRecord { request: RegistryChange; status: 'pending'|'applied'|'rejected'; result?: RegistryChangeResult; createdAt: number }

export interface TaskRecord {
  id: string; actorId: string; agentId: string; payload: TaskPayload; status: TaskStatus; expiresAt: number; version: number;
  sequence: number; result?: TaskResult; approvalId?: string; notifyChatId?: string; notifyMessageId?: number; cancelRequested?: boolean;
}
function decode<T>(value: unknown): T { return typeof value === 'string' ? JSON.parse(value) : value as T; }
function record(row: RowDataPacket): TaskRecord {
  return { id: row.id, actorId: row.actor_id, agentId: row.agent_id, payload: taskPayloadSchema.parse(decode(row.payload_json)), status: row.status,
    expiresAt: Number(row.expires_at), sequence: Number(row.sequence), result: row.result_json ? decode(row.result_json) : undefined,
    version: Number(row.notification_version), cancelRequested: !!row.cancel_requested,approvalId: row.approval_id ?? undefined, notifyChatId: row.notify_chat_id ?? undefined,
    notifyMessageId: row.notify_message_id ? Number(row.notify_message_id) : undefined };
}
export interface TaskStore {
  requestTask?(actor:string,key:string):Promise<TaskRecord|undefined>;
  memory?:ConversationMemory;
  auth?:AuthStore;
  voice?:VoiceStore;
  heartbeat(agentId: string): Promise<void>;
  registry(agentId: string, value: RegistrySnapshot): Promise<void>;
  scripts(agentId: string): Promise<RegistrySnapshot | undefined>;
  create(actorId: string, agentId: string, payload: TaskPayload, idempotencyKey: string): Promise<TaskRecord>;
  approve(approvalId: string, actorId: string, accept: boolean): Promise<TaskRecord | undefined>;
  get(id: string, actorId: string): Promise<TaskRecord | undefined>;
  list(actorId: string): Promise<TaskRecord[]>;
  claim(agentId: string, secret: string, actorId?: string): Promise<ScriptTask | undefined>;
  event(agentId: string, value: TaskEventPayload): Promise<boolean>;
  uncertain(agentId: string): Promise<string[]>;
  recover(agentId: string, disconnected?: boolean): Promise<void>;
  notifyTarget(id: string, actorId: string, chatId: string, messageId: number): Promise<void>;
  notifications(): Promise<TaskRecord[]>;
  notified(id: string, sequence: number): Promise<void>;
  scriptGuides?(actorId:string,agentId:string,projectId:string):Promise<TaskRecord[]>;
  codingPlans?(actorId:string,agentId:string,projectId:string):Promise<TaskRecord[]>;
  holdCoding?(actorId:string,agentId:string):Promise<number>;
  approvalTask?(id:string,actor:string):Promise<TaskRecord|undefined>;
  discussionTarget?(actor:string,agent:string,project:string):Promise<string|undefined>;
  activeProject?(actorId: string,agentId: string): Promise<string | undefined>;
  useProject?(actorId: string,agentId: string,projectId: string): Promise<void>;
  linkResultMessage?(id:string,actorId:string,chatId:string,messageId:number,version:number):Promise<void>;
  taskByMessage?(actorId: string,chatId: string,messageId: number): Promise<TaskRecord | undefined>;
  cancel?(id: string,actorId: string): Promise<boolean>;
  cancellations?(agentId: string,actorId?: string): Promise<Array<{ id: string; actorId: string }>>;
  recordAiUsage?(actorId: string,model: string,outcome: string,usage?: { promptTokens?: number; completionTokens?: number; estimatedCost?: number }): Promise<void>;
  createRegistryChange?(agentId: string,request: RegistryChange): Promise<RegistryChangeRecord>;
  registryChange?(agentId:string,actorId:string,id:string):Promise<RegistryChangeRecord|undefined>;
  registryChanges?(agentId: string,actorId?: string): Promise<RegistryChangeRecord[]>;
  registryResult?(agentId: string,result: RegistryChangeResult): Promise<void>;
}
export class MySqlTaskStore implements TaskStore {
  readonly memory:ConversationMemory;
  readonly auth:AuthStore;
  readonly voice:VoiceStore;
  constructor(readonly pool: Pool) {this.memory=new MySqlConversationMemory(pool,Object.entries(process.env).filter(([key])=>/TOKEN|PASSWORD|SECRET|API_KEY/i.test(key)).map(([,value])=>value??'').filter(Boolean));this.auth=new MySqlCodexAuthStore(pool);this.voice=new MySqlVoiceStore(pool);}
  private async transaction<T>(fn: (connection: PoolConnection) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();
    try { await connection.beginTransaction(); const result = await fn(connection); await connection.commit(); return result; }
    catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  private async audit(c: PoolConnection, actor: string | null, id: string | null, action: string, outcome: string) {
    await c.execute('INSERT INTO raa_audit_logs(actor_id,task_id,action,outcome,created_at) VALUES(?,?,?,?,?)', [actor,id,action,outcome,Date.now()]);
  }
  async heartbeat(agentId: string): Promise<void> {
    await this.pool.execute('UPDATE raa_agents SET last_seen_at=? WHERE id=?',[Date.now(),agentId]);
  }
  async registry(agentId: string, value: RegistrySnapshot): Promise<void> {
    await this.transaction(async c => {
      await c.execute('INSERT INTO raa_agents(id,config_revision,registry_json,last_seen_at,created_at) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE config_revision=VALUES(config_revision),registry_json=VALUES(registry_json),last_seen_at=VALUES(last_seen_at)',
        [agentId,value.configRevision,JSON.stringify(value),Date.now(),Date.now()]);
      await c.execute('UPDATE raa_scripts SET active=FALSE WHERE agent_id=?', [agentId]);
      for (const project of value.projects) {
        await c.execute('INSERT INTO raa_projects(agent_id,id,name,config_revision) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),config_revision=VALUES(config_revision)', [agentId,project.id,project.name,value.configRevision]);
        for (const script of project.scripts) await c.execute('INSERT INTO raa_scripts(agent_id,project_id,id,config_revision,active) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE config_revision=VALUES(config_revision),active=VALUES(active)', [agentId,project.id,script.id,value.configRevision,script.enabled !== false]);
      }
      await this.audit(c,null,null,'registry','updated');
    });
  }
  async scripts(agentId: string): Promise<RegistrySnapshot | undefined> {
    const [rows] = await this.pool.execute<RowDataPacket[]>('SELECT registry_json FROM raa_agents WHERE id=?', [agentId]);
    return rows[0]?.registry_json ? decode(rows[0].registry_json) : undefined;
  }
  async requestTask(actor:string,key:string):Promise<TaskRecord|undefined>{
    const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_tasks WHERE actor_id=? AND idempotency_key=?',[actor,key]);
    return rows[0]?record(rows[0]):undefined;
  }
  async create(actorId: string, agentId: string, payload: TaskPayload, key: string): Promise<TaskRecord> {
    // MySQL JSON can reorder nested keys; match the schema order used on the wire.
    payload=taskPayloadSchema.parse(payload);
    return this.transaction(async c => {
      // Serialize submissions/claims on the Agent row; duplicate Telegram
      // updates across Controller restarts return the existing durable task.
      await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE', [agentId]);
      const [existing] = await c.execute<RowDataPacket[]>('SELECT t.*,a.id AS approval_id FROM raa_tasks t LEFT JOIN raa_approvals a ON a.task_id=t.id WHERE t.idempotency_key=?', [key]);
      if (existing[0]) return record(existing[0]);
      if(payload.inputSource==='voice'){
        const [voice] = await c.execute<RowDataPacket[]>("SELECT actor_id,agent_id,status,task_id,created_at FROM raa_voice_messages WHERE id=? FOR UPDATE",[payload.voiceMessageId??null]);
        const row=voice[0];
        if(!row||row.actor_id!==actorId||row.agent_id!==agentId||row.task_id||!['routing','processed'].includes(row.status)||Number(row.created_at)<Date.now()-300000)throw new Error('VOICE_INTERRUPTED');
      }
      const [configuring] = await c.execute<RowDataPacket[]>("SELECT id FROM raa_registry_changes WHERE agent_id=? AND status='pending' LIMIT 1",[agentId]);
      if (configuring.length) throw new Error('REGISTRY_UPDATING');
      if(['analyze','plan','code','script-plan'].includes(payload.action)){
        const [auth]=await c.execute<RowDataPacket[]>('SELECT active_operation_id FROM raa_codex_auth_state WHERE agent_id=?',[agentId]);
        if(auth[0]?.active_operation_id)throw new Error('CODEX_BUSY');
      }
      const [target] = await c.execute<RowDataPacket[]>('SELECT config_revision FROM raa_scripts WHERE agent_id=? AND project_id=? AND id=? AND active=TRUE', [agentId,payload.projectId,payload.scriptId]);
      if (target[0]?.config_revision !== payload.configRevision) throw new Error('REGISTRY_CHANGED');
      if(payload.action==='code'){
        const [plans]=await c.execute<RowDataPacket[]>("SELECT * FROM raa_tasks WHERE actor_id=? AND agent_id=? AND project_id=? AND action='plan' AND JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.proposal.id'))=? FOR UPDATE",[actorId,agentId,payload.projectId,payload.proposalId??null]);
        const parent=plans[0]?record(plans[0]):undefined;
        if(!parent||parent.cancelRequested||parent.status!=='completed'||!isDeepStrictEqual(parent.result?.proposal,payload.approvedPlan))throw new Error('PLAN_UNAVAILABLE');
      }
      const id = randomUUID(); const now = Date.now(); const expires = now + (['code','verify','service-test','discard','script-run','apply','rollback'].includes(payload.action)?600_000:120_000);
      const status = (needsApproval(payload.action)||payload.confirmationRequired) ? 'awaiting_approval' : 'queued';
      await c.execute('INSERT INTO raa_tasks(id,actor_id,agent_id,project_id,script_id,action,payload_json,status,idempotency_key,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
        [id,actorId,agentId,payload.projectId,payload.scriptId,payload.action,JSON.stringify(payload),status,key,expires,now,now]);
      let approvalId: string | undefined;
      if (needsApproval(payload.action)||payload.confirmationRequired) {
        approvalId = randomUUID();
        await c.execute('INSERT INTO raa_approvals(id,task_id,actor_id,payload_hash,status,expires_at) VALUES(?,?,?,?,?,?)', [approvalId,id,actorId,payloadHash(payload),'pending',expires]);
      }
      if(payload.voiceMessageId)await c.execute("UPDATE raa_voice_messages SET task_id=?,status='routed',updated_at=? WHERE id=?",[id,now,payload.voiceMessageId]);
      await this.audit(c,actorId,id,'task.create',status);
      return { id,actorId,agentId,payload,status,expiresAt: expires,sequence: 0,version: 1,approvalId };
    });
  }
  async approve(id: string, actorId: string, accept: boolean): Promise<TaskRecord | undefined> {
    return this.transaction(async c => {
      const [owners]=await c.execute<RowDataPacket[]>('SELECT t.agent_id FROM raa_approvals a JOIN raa_tasks t ON t.id=a.task_id WHERE a.id=? AND a.actor_id=?',[id,actorId]);
      if(!owners[0]?.agent_id)return;
      await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE',[owners[0].agent_id]);
      const [approvals] = await c.execute<RowDataPacket[]>('SELECT * FROM raa_approvals WHERE id=? FOR UPDATE', [id]);
      const approval = approvals[0];
      if (!approval || approval.actor_id !== actorId || approval.status !== 'pending') return;
      const [tasks] = await c.execute<RowDataPacket[]>('SELECT * FROM raa_tasks WHERE id=? FOR UPDATE', [approval.task_id]);
      const task = tasks[0] ? record(tasks[0]) : undefined;
      if (!task || task.cancelRequested || task.status !== 'awaiting_approval') return;
      const expired = Number(approval.expires_at) <= Date.now() || task.expiresAt <= Date.now();
      const [targets] = await c.execute<RowDataPacket[]>('SELECT config_revision FROM raa_scripts WHERE agent_id=? AND project_id=? AND id=? AND active=TRUE', [task.agentId,task.payload.projectId,task.payload.scriptId]);
      let planAllowed=true;
      if(task.payload.action==='code'){
        const [parents]=await c.execute<RowDataPacket[]>("SELECT cancel_requested,status FROM raa_tasks WHERE actor_id=? AND agent_id=? AND action='plan' AND JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.proposal.id'))=? FOR UPDATE",[actorId,task.agentId,task.payload.proposalId??null]);
        planAllowed=parents.length===1&&!parents[0]!.cancel_requested&&parents[0]!.status==='completed';
      }
      const [context]=await c.execute<RowDataPacket[]>('SELECT project_id FROM raa_conversations WHERE actor_id=? AND agent_id=?',[actorId,task.agentId]);
      const valid = (!context[0]||context[0].project_id===task.payload.projectId) && planAllowed && payloadHash(task.payload) === approval.payload_hash && targets[0]?.config_revision === task.payload.configRevision;
      const status: TaskStatus = expired ? 'expired' : accept && valid ? 'queued' : 'cancelled';
      await c.execute('UPDATE raa_approvals SET status=?,consumed_at=? WHERE id=?', [status === 'queued' ? 'consumed' : status,Date.now(),id]);
      await c.execute('UPDATE raa_tasks SET status=?,updated_at=?,notification_version=notification_version+1 WHERE id=?', [status,Date.now(),task.id]);
      await this.audit(c,actorId,task.id,'approval',status);
      return { ...task,status,version: task.version + 1,approvalId: id };
    });
  }
  async get(id: string, actorId: string): Promise<TaskRecord | undefined> {
    const [rows] = await this.pool.execute<RowDataPacket[]>('SELECT t.*,a.id AS approval_id FROM raa_tasks t LEFT JOIN raa_approvals a ON a.task_id=t.id WHERE t.id=? AND t.actor_id=?', [id,actorId]);
    return rows[0] ? record(rows[0]) : undefined;
  }
  async list(actorId: string): Promise<TaskRecord[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>('SELECT t.*,a.id AS approval_id FROM raa_tasks t LEFT JOIN raa_approvals a ON a.task_id=t.id WHERE t.actor_id=? ORDER BY t.created_at DESC LIMIT 10', [actorId]);
    return rows.map(record);
  }
  async claim(agentId: string, secret: string, actorId?: string): Promise<ScriptTask | undefined> {
    return this.transaction(async c => {
      await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE', [agentId]);
      const [rows] = await c.execute<RowDataPacket[]>(`SELECT t.* FROM raa_tasks t WHERE t.agent_id=? AND t.status='queued' AND t.expires_at>? AND (? IS NULL OR t.actor_id=?)
        AND t.cancel_requested=FALSE AND (t.action IN ('logs','status','analyze','plan','script-plan') OR NOT EXISTS (SELECT 1 FROM raa_tasks b WHERE b.agent_id=t.agent_id AND b.project_id=t.project_id AND b.action IN ('start','stop','restart','code','verify','service-test','discard','script-run','apply','rollback') AND b.status IN ('dispatched','accepted','running','unknown')))
        ORDER BY t.created_at,t.id LIMIT 1 FOR UPDATE SKIP LOCKED`, [agentId,Date.now(),actorId ?? null,actorId ?? null]);
      if (!rows[0]) return;
      const row = record(rows[0]);
      const task: ScriptTask = taskForAgent({ id: row.id,actorId: row.actorId,expiresAt: new Date(row.expiresAt).toISOString(),payload: row.payload });
      if (needsApproval(row.payload.action)||row.payload.confirmationRequired) {
        const [approvals] = await c.execute<RowDataPacket[]>('SELECT * FROM raa_approvals WHERE task_id=?', [row.id]);
        const approval = approvals[0];
        if (!approval || approval.status !== 'consumed' || Number(approval.expires_at) <= Date.now() || approval.payload_hash !== payloadHash(row.payload)) {
          await c.execute("UPDATE raa_tasks SET status='expired',updated_at=?,notification_version=notification_version+1 WHERE id=?", [Date.now(),row.id]); return;
        }
        task.approval = { id: approval.id,expiresAt: new Date(Number(approval.expires_at)).toISOString(),signature: '0'.repeat(64) };
        task.approval.signature = approvalSignature(task, secret);
      }
      await c.execute("UPDATE raa_tasks SET status='dispatched',lease_until=?,updated_at=? WHERE id=?", [Date.now()+20_000,Date.now(),row.id]);
      await this.audit(c,row.actorId,row.id,'task.dispatch','dispatched');
      return task;
    });
  }
  async event(agentId: string, value: TaskEventPayload): Promise<boolean> {
    return this.transaction(async c => {
      const [rows] = await c.execute<RowDataPacket[]>('SELECT * FROM raa_tasks WHERE id=? AND agent_id=? FOR UPDATE', [value.taskId,agentId]);
      if (!rows[0]) return false;
      const task = record(rows[0]);
      const [duplicates] = await c.execute<RowDataPacket[]>('SELECT event_id FROM raa_task_events WHERE event_id=? OR (task_id=? AND sequence=?)', [value.eventId,value.taskId,value.sequence]);
      if (duplicates.length) return true;
      await c.execute('INSERT INTO raa_task_events VALUES(?,?,?,?,?,?)', [value.eventId,value.taskId,value.sequence,value.status,JSON.stringify(value),Date.now()]);
      if (value.sequence > task.sequence && canTransition(task.status,value.status)) {
        const changed = value.status !== task.status || JSON.stringify(value.result) !== JSON.stringify(task.result);
        await c.execute('UPDATE raa_tasks SET status=?,sequence=?,result_json=?,updated_at=?,notification_version=notification_version+? WHERE id=?', [value.status,value.sequence,value.result ? JSON.stringify(value.result) : null,Date.now(),changed ? 1 : 0,task.id]);
        await this.audit(c,task.actorId,task.id,'task.event',value.status);
      }
      return true;
    });
  }
  async recover(agentId: string, disconnected = false): Promise<void> {
    await this.transaction(async c => {
      const now = Date.now();
      const [rows] = await c.execute<RowDataPacket[]>(`SELECT id,actor_id,status FROM raa_tasks WHERE agent_id=? AND
        ((status IN ('queued','awaiting_approval') AND expires_at<=?) OR
         (status IN ('dispatched','accepted','running') AND (? OR (status='dispatched' AND lease_until<=?) OR updated_at<=?))) FOR UPDATE`,
        [agentId,now,disconnected,now,now-180_000]);
      for (const row of rows) {
        const status = ['queued','awaiting_approval'].includes(row.status) ? 'expired' : 'unknown';
        await c.execute('UPDATE raa_tasks SET status=?,updated_at=?,notification_version=notification_version+1 WHERE id=?',[status,now,row.id]);
        await this.audit(c,row.actor_id,row.id,'task.recover',status);
      }
      await c.execute("UPDATE raa_approvals SET status='expired' WHERE status='pending' AND expires_at<=?", [now]);
    });
  }
  async uncertain(agentId: string): Promise<string[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>("SELECT id FROM raa_tasks WHERE agent_id=? AND status='unknown' ORDER BY created_at LIMIT 50", [agentId]);
    return rows.map(row => row.id);
  }
  async notifyTarget(id: string, actor: string, chatId: string, messageId: number): Promise<void> {
    await this.pool.execute('UPDATE raa_tasks SET notify_chat_id=?,notify_message_id=? WHERE id=? AND actor_id=?', [chatId,messageId,id,actor]);
  }
  async linkResultMessage(id:string,actor:string,chatId:string,messageId:number,version:number):Promise<void>{
    await this.pool.execute('UPDATE raa_tasks SET notify_chat_id=?,notify_message_id=?,notified_version=GREATEST(notified_version,?) WHERE id=? AND actor_id=?',[chatId,messageId,version,id,actor]);
  }
  async notifications(): Promise<TaskRecord[]> {
    const [rows] = await this.pool.query<RowDataPacket[]>("SELECT * FROM raa_tasks WHERE notify_chat_id IS NOT NULL AND notify_message_id IS NOT NULL AND notification_version>notified_version AND status<>'awaiting_approval' ORDER BY updated_at LIMIT 10");
    return rows.map(record);
  }
  async notified(id: string, version: number): Promise<void> {
    await this.pool.execute('UPDATE raa_tasks SET notified_version=GREATEST(notified_version,?) WHERE id=?', [version,id]);
  }
  async scriptGuides(actorId:string,agentId:string,projectId:string):Promise<TaskRecord[]>{
    const [rows]=await this.pool.execute<RowDataPacket[]>(`SELECT t.* FROM raa_tasks t WHERE t.actor_id=? AND t.agent_id=? AND t.project_id=? AND t.action='script-plan' AND t.status='completed' AND t.cancel_requested=FALSE AND JSON_EXTRACT(t.result_json,'$.scriptProposal.id') IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM raa_tasks newer WHERE newer.actor_id=t.actor_id AND newer.agent_id=t.agent_id AND newer.project_id=t.project_id AND newer.action='script-plan' AND newer.status='completed' AND newer.cancel_requested=FALSE
      AND JSON_UNQUOTE(JSON_EXTRACT(newer.result_json,'$.scriptProposal.entrypoint'))=JSON_UNQUOTE(JSON_EXTRACT(t.result_json,'$.scriptProposal.entrypoint')) AND (newer.created_at>t.created_at OR (newer.created_at=t.created_at AND newer.id>t.id))) ORDER BY t.created_at DESC LIMIT 21`,[actorId,agentId,projectId]);
    return rows.map(record).filter(task=>task.result?.scriptProposal&&Date.parse(task.result.scriptProposal.expiresAt)>Date.now());
  }
  async codingPlans(actorId:string,agentId:string,projectId:string):Promise<TaskRecord[]> {
    const [rows]=await this.pool.execute<RowDataPacket[]>(`SELECT t.*,a.id AS approval_id FROM raa_tasks t LEFT JOIN raa_approvals a ON a.task_id=t.id
      WHERE t.actor_id=? AND t.agent_id=? AND t.project_id=? AND t.cancel_requested=FALSE AND (
      (t.action='plan' AND t.status='completed' AND JSON_UNQUOTE(JSON_EXTRACT(t.result_json,'$.code'))='PLAN_READY'
       AND NOT EXISTS (SELECT 1 FROM raa_tasks child WHERE child.actor_id=t.actor_id AND child.agent_id=t.agent_id AND child.action='code' AND JSON_UNQUOTE(JSON_EXTRACT(child.payload_json,'$.proposalId'))=JSON_UNQUOTE(JSON_EXTRACT(t.result_json,'$.proposal.id'))))
      OR (t.action='code' AND t.status='awaiting_approval' AND t.expires_at>?)) ORDER BY t.created_at DESC LIMIT 21`,[actorId,agentId,projectId,Date.now()]);
    return rows.map(record).filter(task=>{const proposal=task.payload.action==='plan'?task.result?.proposal:task.payload.approvedPlan;return proposal&&Date.parse(proposal.expiresAt)>Date.now();});
  }

  async holdCoding(actorId:string,agentId:string):Promise<number> {
    return this.transaction(async c=>{
      await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE',[agentId]);
      const [rows]=await c.execute<RowDataPacket[]>("SELECT * FROM raa_tasks WHERE actor_id=? AND agent_id=? AND action IN ('plan','code') AND cancel_requested=FALSE AND (status NOT IN ('completed','failed','cancelled','expired') OR (action='plan' AND status='completed')) FOR UPDATE",[actorId,agentId]);
      for(const row of rows){
        const status=['queued','awaiting_approval'].includes(row.status)?'cancelled':row.status;
        await c.execute('UPDATE raa_tasks SET cancel_requested=TRUE,status=?,updated_at=?,notification_version=notification_version+1 WHERE id=?',[status,Date.now(),row.id]);
        await this.audit(c,actorId,row.id,'coding.hold',status==='completed'?'plan.invalidated':status);
      }
      return rows.length;
    });
  }
  async discussionTarget(actor:string,agent:string,project:string):Promise<string|undefined>{const [rows]=await this.pool.execute<RowDataPacket[]>("SELECT script_id FROM raa_tasks WHERE actor_id=? AND agent_id=? AND project_id=? AND action IN ('analyze','plan') AND status='completed' AND cancel_requested=FALSE ORDER BY created_at DESC LIMIT 1",[actor,agent,project]);return rows[0]?.script_id;}
  async approvalTask(id:string,actor:string):Promise<TaskRecord|undefined>{const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT t.*,a.id AS approval_id FROM raa_tasks t JOIN raa_approvals a ON a.task_id=t.id WHERE a.id=? AND t.actor_id=?',[id,actor]);return rows[0]?record(rows[0]):undefined;}
  async activeProject(actorId: string,agentId: string): Promise<string | undefined> {
    const [rows] = await this.pool.execute<RowDataPacket[]>('SELECT project_id FROM raa_conversations WHERE actor_id=? AND agent_id=?',[actorId,agentId]);
    return rows[0]?.project_id;
  }
  async useProject(actorId: string,agentId: string,projectId: string): Promise<void> {
    const registry = await this.scripts(agentId);
    if (!registry?.projects.some(project => project.id === projectId)) throw new Error('UNKNOWN_PROJECT');
    await this.transaction(async c=>{
      await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE',[agentId]);
      await c.execute("UPDATE raa_tasks SET status='cancelled',cancel_requested=TRUE,updated_at=?,notification_version=notification_version+1 WHERE actor_id=? AND agent_id=? AND project_id<>? AND status='awaiting_approval'",[Date.now(),actorId,agentId,projectId]);
      await c.execute('INSERT INTO raa_conversations VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE project_id=VALUES(project_id),updated_at=VALUES(updated_at)',[actorId,agentId,projectId,Date.now()]);
      await this.audit(c,actorId,null,'project.select',projectId.slice(0,40));
    });
  }
  async taskByMessage(actorId: string,chatId: string,messageId: number): Promise<TaskRecord | undefined> {
    const [rows] = await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_tasks WHERE actor_id=? AND notify_chat_id=? AND notify_message_id=? LIMIT 1',[actorId,chatId,messageId]);
    return rows[0] ? record(rows[0]) : undefined;
  }
  async cancel(id: string,actorId: string): Promise<boolean> {
    return this.transaction(async c => {
      const [rows] = await c.execute<RowDataPacket[]>('SELECT * FROM raa_tasks WHERE id=? AND actor_id=? FOR UPDATE',[id,actorId]);
      if (!rows[0] || !['analyze','plan','code','script-plan','script-run'].includes(rows[0].action) || terminalStatuses.includes(rows[0].status)) return false;
      const queued = ['queued','awaiting_approval'].includes(rows[0].status);
      await c.execute('UPDATE raa_tasks SET cancel_requested=TRUE,status=?,updated_at=?,notification_version=notification_version+1 WHERE id=?',[queued ? 'cancelled' : rows[0].status,Date.now(),id]);
      await this.audit(c,actorId,id,'analysis.cancel',queued ? 'cancelled' : 'requested'); return true;
    });
  }
  async cancellations(agentId: string,actorId?: string): Promise<Array<{ id: string; actorId: string }>> {
    const [rows] = await this.pool.execute<RowDataPacket[]>("SELECT id,actor_id FROM raa_tasks WHERE agent_id=? AND cancel_requested=TRUE AND status IN ('dispatched','accepted','running','unknown') AND (? IS NULL OR actor_id=?) LIMIT 20",[agentId,actorId ?? null,actorId ?? null]);
    return rows.map(row => ({ id: row.id,actorId: row.actor_id }));
  }
  async recordAiUsage(actorId: string,model: string,outcome: string,usage: { promptTokens?: number; completionTokens?: number; estimatedCost?: number } = {}): Promise<void> {
    const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
    await this.pool.execute('INSERT INTO raa_ai_usage(id,actor_id,provider,model,prompt_tokens,completion_tokens,estimated_cost,outcome,created_at) VALUES(?,?,?,?,?,?,?,?,?)',[randomUUID(),actorId,'deepinfra',model,count(usage.promptTokens),count(usage.completionTokens),count(usage.estimatedCost),outcome,Date.now()]);
  }
  async createRegistryChange(agentId: string,request: RegistryChange): Promise<RegistryChangeRecord> {
    return this.transaction(async c => {
      await c.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE',[agentId]);
      const [previous] = await c.execute<RowDataPacket[]>('SELECT * FROM raa_registry_changes WHERE id=?',[request.id]);
      if (previous[0]) {
        if (previous[0].actor_id !== request.actorId || previous[0].agent_id !== agentId || !isDeepStrictEqual(decode(previous[0].request_json),request)) throw new Error('REQUEST_CONFLICT');
        return { request,status: previous[0].status,result: previous[0].result_json ? decode(previous[0].result_json) : undefined,createdAt: Number(previous[0].created_at) };
      }
      const [pending] = await c.execute<RowDataPacket[]>("SELECT id FROM raa_registry_changes WHERE agent_id=? AND status='pending' LIMIT 1",[agentId]);
      const [tasks] = await c.execute<RowDataPacket[]>("SELECT id FROM raa_tasks WHERE agent_id=? AND status IN ('awaiting_approval','queued','dispatched','accepted','running','unknown') LIMIT 1",[agentId]);
      if (pending.length || tasks.length) throw new Error('BUSY');
      const [agents] = await c.execute<RowDataPacket[]>('SELECT config_revision FROM raa_agents WHERE id=?',[agentId]);
      if (agents[0]?.config_revision !== request.baseRevision) throw new Error('REVISION_CHANGED');
      const now = Date.now();
      await c.execute('INSERT INTO raa_registry_changes(id,actor_id,agent_id,project_id,script_id,request_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',[
        request.id,request.actorId,agentId,request.projectId,request.definition.id,JSON.stringify(request),'pending',now,now]);
      await this.audit(c,request.actorId,null,'registry.request','pending'); return { request,status: 'pending',createdAt: now };
    });
  }
  async registryChange(agentId:string,actorId:string,id:string):Promise<RegistryChangeRecord|undefined>{
    const [rows]=await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_registry_changes WHERE id=? AND agent_id=? AND actor_id=?',[id,agentId,actorId]);
    const row=rows[0];return row?{request:decode<RegistryChange>(row.request_json),status:row.status,result:row.result_json?decode<RegistryChangeResult>(row.result_json):undefined,createdAt:Number(row.created_at)}:undefined;
  }
  async registryChanges(agentId: string,actorId?: string): Promise<RegistryChangeRecord[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>('SELECT * FROM raa_registry_changes WHERE agent_id=? AND (? IS NULL OR actor_id=?) ORDER BY created_at DESC LIMIT 30',[agentId,actorId ?? null,actorId ?? null]);
    return rows.map(row => ({ request: decode<RegistryChange>(row.request_json),status: row.status,result: row.result_json ? decode<RegistryChangeResult>(row.result_json) : undefined,createdAt: Number(row.created_at) }));
  }
  async registryResult(agentId: string,result: RegistryChangeResult): Promise<void> {
    await this.transaction(async c => {
      const [rows] = await c.execute<RowDataPacket[]>('SELECT * FROM raa_registry_changes WHERE id=? AND agent_id=? FOR UPDATE',[result.id,agentId]);
      if (!rows[0] || rows[0].status !== 'pending') return;
      await c.execute("UPDATE raa_registry_changes SET status=?,result_json=?,updated_at=? WHERE id=?",[result.status,JSON.stringify(result),Date.now(),result.id]);
      await this.audit(c,rows[0].actor_id,null,'registry.result',result.code);
    });
  }
  // Explicit local operator correction, never callable over Telegram/WSS.
  async resolveUnknown(id: string): Promise<void> {
    await this.transaction(async c => {
      const [rows] = await c.execute<RowDataPacket[]>('SELECT * FROM raa_tasks WHERE id=? FOR UPDATE',[id]);
      if (!rows[0] || rows[0].status !== 'unknown') throw new Error('Task is not unknown');
      const result: TaskResult = { code: 'EXECUTION_FAILED',processStatus: 'stopped',text: 'Resolved by local operator after confirming the entire worker tree was stopped.' };
      await c.execute("UPDATE raa_tasks SET status='failed',result_json=?,updated_at=?,notification_version=notification_version+1 WHERE id=?",[JSON.stringify(result),Date.now(),id]);
      await this.audit(c,'local-operator',id,'task.resolve','failed');
    });
  }
}
