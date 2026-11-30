import { randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { describe,expect,it,vi } from 'vitest';
import { MySqlVoiceStore } from '../apps/controller/src/voice-store.js';
import { MySqlTaskStore } from '../apps/controller/src/task-store.js';
import type { TaskPayload } from '../packages/protocol/src/index.js';
function fixture(answer:(sql:string,args?:unknown[])=>unknown[][]){
 const execute=vi.fn(async(sql:string,args?:unknown[])=>answer(sql,args));const c={execute,beginTransaction:vi.fn(async()=>{}),commit:vi.fn(async()=>{}),rollback:vi.fn(async()=>{}),release:vi.fn()};const pool={execute,getConnection:vi.fn(async()=>c)} as unknown as Pool;
 return{pool,c,execute,voice:new MySqlVoiceStore(pool),tasks:new MySqlTaskStore(pool)};
}
describe('voice persistence transaction boundaries',()=>{
 it('deduplicates Telegram update IDs durably without retaining provider URLs or files',async()=>{
  let inserts=0;const f=fixture(()=>[[{affectedRows:++inserts===1?1:0}]]);
  // mysql execute returns a ResultSetHeader, rather than rows for INSERT.
  f.execute.mockImplementation(async()=>[{affectedRows:++inserts===1?1:0}] as any);inserts=0;
  const input={updateId:1,actorId:'123',agentId:'rdp-01',chatId:'123',messageId:1,duration:3};
  expect(await f.voice.receive(input)).toMatch(/^[a-f0-9-]{36}$/);expect(await f.voice.receive(input)).toBeUndefined();
  expect(f.execute.mock.calls[0]![0]).toContain('INSERT IGNORE');expect(JSON.stringify(f.execute.mock.calls)).not.toMatch(/file_id|bot.*token|https:\/\//);
 });
 it('commits transcript and STT usage together, or rolls both back',async()=>{
  const f=fixture(()=>[]);f.execute.mockImplementation(async()=>[{affectedRows:1}] as any);
  await f.voice.transcribed(randomUUID(),'Cek status API','openai/whisper-large-v3-turbo',1234,2,.00001);
  expect(f.c.commit).toHaveBeenCalledOnce();expect(f.execute.mock.calls.some(([sql])=>sql.includes('audio_seconds,voice_message_id'))).toBe(true);
  f.execute.mockRejectedValueOnce(new Error('db unavailable'));await expect(f.voice.transcribed(randomUUID(),'text','model',12,1)).rejects.toThrow();expect(f.c.rollback).toHaveBeenCalledOnce();
 });
 it('atomically links a queued task to its voice before dispatch, without creating an approval',async()=>{
  const voiceId=randomUUID();const payload:TaskPayload={action:'stop',projectId:'bot-check',scriptId:'api',lines:50,configRevision:'a'.repeat(64),inputSource:'voice',voiceMessageId:voiceId,plan:['api']};
  const f=fixture(sql=>sql.includes('SELECT actor_id,agent_id,status,task_id,created_at')?[[{actor_id:'123',agent_id:'rdp-01',status:'routing',task_id:null,created_at:Date.now()}]]:sql.includes('SELECT config_revision')?[[{config_revision:'a'.repeat(64)}]]:[[]]);
  const task=await f.tasks.create('123','rdp-01',payload,'voice:test');expect(task.status).toBe('queued');expect(task.approvalId).toBeUndefined();
  expect(f.execute.mock.calls.some(([sql,args])=>sql.includes("status='routed'")&&args?.includes(task.id)&&args?.includes(voiceId))).toBe(true);expect(f.execute.mock.calls.some(([sql])=>sql.startsWith('INSERT INTO raa_approvals'))).toBe(false);expect(f.c.commit).toHaveBeenCalledOnce();
 });
 it.each(['cancelled','interrupted','wrong-owner','expired'])('refuses task creation for %s voice',async kind=>{
  const payload:TaskPayload={action:'restart',projectId:'bot-check',scriptId:'api',lines:50,configRevision:'a'.repeat(64),inputSource:'voice',voiceMessageId:randomUUID()};
  const f=fixture(sql=>sql.includes('SELECT actor_id,agent_id,status,task_id,created_at')?[[{actor_id:kind==='wrong-owner'?'999':'123',agent_id:'rdp-01',status:kind==='wrong-owner'||kind==='expired'?'routing':kind,created_at:kind==='expired'?Date.now()-301000:Date.now()}]]:[[]]);
  await expect(f.tasks.create('123','rdp-01',payload,'voice:test')).rejects.toThrow('VOICE_INTERRUPTED');expect(f.c.rollback).toHaveBeenCalledOnce();expect(f.execute.mock.calls.some(([sql])=>sql.startsWith('INSERT INTO raa_tasks'))).toBe(false);
 });
 it('interrupts incomplete inputs on restart without rescheduling committed tasks, and prunes content only',async()=>{
  const f=fixture(()=>[[]]);await f.voice.recover('rdp-01');await f.voice.prune(30,'rdp-01');
  expect(f.execute.mock.calls[0]![0]).toContain('task_id IS NULL');expect(f.execute.mock.calls[1]![0]).toContain('SET transcript=NULL');expect(f.execute.mock.calls.some(([sql])=>/DELETE|task.execute/.test(sql))).toBe(false);
 });
});
