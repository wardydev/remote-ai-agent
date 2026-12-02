import{describe,it,expect,vi}from'vitest';import{kidsTask,deepInfraSummary,kidsPersonality}from'../apps/controller/src/kids.js';import type{TaskRecord}from'../apps/controller/src/task-store.js';
const task:TaskRecord={id:'00000000-0000-4000-8000-000000000001',actorId:'123',agentId:'rdp-01',payload:{action:'stop',projectId:'demo',scriptId:'api',configRevision:'a'.repeat(64),lines:50},status:'completed',expiresAt:Date.now(),sequence:2,version:2,result:{code:'STOPPED',pid:12345}};
describe('Kids presentation boundary',()=>{
 it('shows Dad a confirmed outcome without protocol IDs, revision or PID',()=>{expect(kidsTask(task)).toBe('Done, Dad. demo/api berhasil dihentikan.');expect(kidsTask(task)).not.toContain(task.id);});
 it('never presents queued or unknown actions as successful',()=>{expect(kidsTask({...task,status:'queued'})).toContain('menunggu Agent');expect(kidsTask({...task,status:'unknown'})).toContain('belum bisa Kids pastikan');});
 it('retains scope and exact approved file list in approval presentation',()=>{expect(kidsTask({...task,status:'awaiting_approval',payload:{...task.payload,testDescription:'GET http://127.0.0.1:4567/health'}})).toContain('GET http://127.0.0.1:4567/health');});
 it('sends only sanitized report data to summarization and rejects HTTP failures',async()=>{const request=vi.fn(async(_url:unknown,_options?:RequestInit)=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'Dad, ada indikasi error; belum pasti.'}}]})));expect(await deepInfraSummary('key','model',['PRIVATE'],request as typeof fetch)('Log PRIVATE')).toContain('belum pasti');expect(String(request.mock.calls[0]?.[1])).not.toContain('PRIVATE');await expect(deepInfraSummary('key','model',[],async()=>new Response('',{status:500}))('report')).rejects.toThrow();});
 it('uses the same personality in report summarization and normalizes formal model prose',async()=>{
  const request=vi.fn(async(_url:unknown,_options?:RequestInit)=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'Hello! Saya belum yakin, apakah Anda mau periksa lagi?'}}]})));
  const text=await deepInfraSummary('key','model',[],request as typeof fetch)('A task completed, process status unavailable.');
  expect(text).toBe('Dad, Kids belum yakin, apakah Dad mau periksa lagi?');const body=JSON.parse(String(request.mock.calls[0]?.[1]?.body));expect(body.messages[0].content).toContain(kidsPersonality);expect(body.messages[0].content).toContain('bukan proses sedang berjalan');
 });

});
