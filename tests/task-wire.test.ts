import { randomUUID } from 'node:crypto';
import { describe,expect,it } from 'vitest';
import { taskForAgent } from '../apps/controller/src/task-wire.js';
import { formatTask } from '../apps/controller/src/tasks.js';
import { controllerEventSchema,type ScriptTask } from '../packages/protocol/src/index.js';
const sample=():ScriptTask=>({id:randomUUID(),actorId:'123',expiresAt:new Date(Date.now()+120000).toISOString(),payload:{action:'status',projectId:'bot-check',scriptId:'api',lines:50,configRevision:'a'.repeat(64)}});
describe('voice execution projection',()=>{
 it('does not mutate an audit payload and validates against the existing task envelope',()=>{
  const task=sample();task.payload={...task.payload,inputSource:'voice',voiceMessageId:randomUUID()};const wire=taskForAgent(task);
  expect(wire.payload).not.toHaveProperty('inputSource');expect(wire.payload).not.toHaveProperty('voiceMessageId');expect(task.payload).toHaveProperty('inputSource','voice');
  expect(controllerEventSchema.safeParse({version:1,messageId:randomUUID(),agentId:'rdp-01',timestamp:new Date().toISOString(),type:'task.execute',payload:wire}).success).toBe(true);
 });
 it('leaves existing non-voice tasks alone and does not rewrite signed voice payloads',()=>{
  const task=sample();expect(taskForAgent(task)).toBe(task);task.approval={id:randomUUID(),expiresAt:task.expiresAt,signature:'a'.repeat(64)};expect(taskForAgent(task)).toBe(task);
  task.payload={...task.payload,inputSource:'voice',voiceMessageId:randomUUID()};expect(()=>taskForAgent(task)).toThrow('SIGNED_VOICE_PAYLOAD');
 });
 it('explains an unknown task with no Agent events without claiming the API is down or retrying it',()=>{
  const task=sample();const text=formatTask({...task,agentId:'rdp-01',status:'unknown',expiresAt:Date.parse(task.expiresAt),sequence:0,version:1});
  expect(text).toContain('NO_AGENT_EVENT');expect(text).toContain('tidak diulang otomatis');expect(text).not.toContain('Proses: stopped');
 });
});
