import { randomUUID } from 'node:crypto';
import type { Pool, ResultSetHeader } from 'mysql2/promise';
export interface VoiceInputRecord {
 updateId: number; actorId: string; agentId: string; chatId: string; messageId: number; duration: number;
}
export interface VoiceStore {
 receive(input: VoiceInputRecord): Promise<string | undefined>;
 transcribed(id: string, transcript: string, model: string, bytes: number, seconds: number, cost?: number): Promise<void>;
 finish(id: string, code: 'PROCESSED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED'): Promise<void>;
 recover(agentId: string): Promise<void>;
 prune(retentionDays: number, agentId: string): Promise<void>;
}
export class MySqlVoiceStore implements VoiceStore {
 constructor(private readonly pool: Pool) {}
 async receive(input: VoiceInputRecord): Promise<string | undefined> {
  const id = randomUUID(), now = Date.now();
  const [result] = await this.pool.execute<ResultSetHeader>('INSERT IGNORE INTO raa_voice_messages(id,telegram_update_id,actor_id,agent_id,chat_id,telegram_message_id,duration_seconds,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,\'processing\',?,?)',
   [id,input.updateId,input.actorId,input.agentId,input.chatId,input.messageId,input.duration,now,now]);
  return result.affectedRows === 1 ? id : undefined;
 }
 async transcribed(id: string, transcript: string, model: string, bytes: number, seconds: number, cost?: number): Promise<void> {
  const c = await this.pool.getConnection();
  try {
   await c.beginTransaction();
   const [result] = await c.execute<ResultSetHeader>("UPDATE raa_voice_messages SET transcript=?,model=?,byte_length=?,status='routing',updated_at=? WHERE id=? AND status='processing'", [transcript,model,bytes,Date.now(),id]);
   if (result.affectedRows !== 1) throw new Error('VOICE_INTERRUPTED');
   await c.execute("INSERT INTO raa_ai_usage(id,actor_id,provider,model,outcome,created_at,audio_seconds,voice_message_id,estimated_cost) SELECT ?,actor_id,'deepinfra',?,'transcribed',?,?,id,? FROM raa_voice_messages WHERE id=?", [randomUUID(),model,Date.now(),seconds,cost??null,id]);
   await c.commit();
  } catch (error) { await c.rollback(); throw error; } finally { c.release(); }
 }
 async finish(id: string, code: 'PROCESSED' | 'FAILED' | 'CANCELLED' | 'INTERRUPTED'): Promise<void> {
  await this.pool.execute("UPDATE raa_voice_messages SET status=?,code=?,updated_at=? WHERE id=? AND task_id IS NULL AND status IN ('processing','routing')", [code==='PROCESSED'?'processed':code.toLowerCase(),code,Date.now(),id]);
 }
 async recover(agentId: string): Promise<void> {
  // No task is replayed. A committed task link survives and uses the normal queue.
  await this.pool.execute("UPDATE raa_voice_messages SET status='interrupted',code='INTERRUPTED',updated_at=? WHERE agent_id=? AND status IN ('processing','routing') AND task_id IS NULL", [Date.now(),agentId]);
 }
 async prune(retentionDays: number, agentId: string): Promise<void> {
  const before = Date.now() - Math.max(1,retentionDays)*86400000;
  // Keep IDs/tombstones for durable deduplication; remove retained content only.
  await this.pool.execute('UPDATE raa_voice_messages SET transcript=NULL WHERE agent_id=? AND created_at<? AND transcript IS NOT NULL', [agentId,before]);
 }
}
