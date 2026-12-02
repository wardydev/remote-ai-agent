import{describe,it,expect,vi}from'vitest';import{AgentLoop}from'../apps/controller/src/agent-loop.js';import{DeepInfraLoopModel}from'../apps/controller/src/loop-model.js';import type{LoopStore}from'../apps/controller/src/loop-store.js';import type{TaskService}from'../apps/controller/src/tasks.js';import type{InspectionService}from'../apps/controller/src/inspection.js';import type{TaskRecord}from'../apps/controller/src/task-store.js';
const id='b7ae0bbc-29dd-44d3-9c97-34d1cb7021a9';
function fixture(){
 const record:TaskRecord={id,actorId:'123',agentId:'rdp-01',payload:{action:'logs',projectId:'bot-check',scriptId:'multi-check',lines:40,configRevision:'a'.repeat(64)},status:'completed',version:1,sequence:1,expiresAt:Date.now()+60000,result:{code:'LOGS',text:'Semrush 1 => Unknown Error'}};
 const tasks={agentId:'rdp-01',contextFor:vi.fn(async()=>'{"topic":"semrush"}'),store:{activeProject:vi.fn(async()=> 'bot-check'),scripts:vi.fn(async()=>({projects:[{id:'bot-check',scripts:[{id:'api',role:'api'},{id:'multi-check',role:'worker'}]}]})),get:vi.fn(async()=>record),memory:{append:vi.fn()}},submit:vi.fn(async(_actor:string,_action:string,..._rest:unknown[])=>record),prepareProcess:vi.fn(async()=>({...record,status:'awaiting_approval'})),prepareWorkflow:vi.fn(),approve:vi.fn(),approveCoding:vi.fn(),remember:vi.fn(async()=>{})};
 const inspection={request:vi.fn(async()=>({ok:true,code:'OK',text:'app/check/semrush.js:5: regex pattern'}))};
 const journal={begin:vi.fn(async()=>({fresh:true,run:{id,actor:'123',agent:'rdp-01',project:'bot-check',status:'running'}})),step:vi.fn(async()=>{}),finish:vi.fn(async()=>{}),pending:vi.fn(async():Promise<string|undefined>=>undefined),recover:vi.fn(async()=>{})};
 const model={turn:vi.fn()};const loop=new AgentLoop(tasks as unknown as TaskService,inspection as unknown as InspectionService,model,journal as unknown as LoopStore);const progress=vi.fn(async(_label:string)=>{});const input={actor:'123',project:'bot-check',key:'update1',text:'analisis kenapa pada log Semrush error',replyTask:record};return{tasks,inspection,journal,model,loop,progress,input};
}
const call=(name:string,args:unknown)=>({call:{id:'call1',name,arguments:JSON.stringify(args)}});
describe('bounded tool-driven conversation loop',()=>{
 it('follows log -> search -> read -> Codex without requiring a script name in the user question',async()=>{
  const f=fixture();f.model.turn.mockResolvedValueOnce(call('process_read',{action:'logs',scriptId:'multi-check'})).mockResolvedValueOnce(call('files',{operation:'search_code',query:'semrush'})).mockResolvedValueOnce(call('files',{operation:'read_file',path:'app/check/semrush.js',line:1})).mockResolvedValueOnce(call('investigate',{scriptId:'multi-check',question:'Jelaskan error Semrush dari log dan regex terkait; tanpa perubahan.'})).mockResolvedValueOnce({text:'Dad, regex perlu diuji; penyebab belum pasti.'});
  const result=await f.loop.run(f.input,f.progress);expect(result.text).toContain('belum pasti');expect(f.inspection.request).toHaveBeenCalledTimes(2);expect(f.tasks.submit.mock.calls[0]?.[1]).toBe('logs');expect(f.progress.mock.calls.map(([label])=>label)).toContain('Membaca file…');expect(f.tasks.prepareProcess).not.toHaveBeenCalled();expect(f.journal.step).toHaveBeenCalledTimes(8);
 });
 it('answers a greeting without running any tool',async()=>{const f=fixture();f.model.turn.mockResolvedValue({text:'Hi Dad, Kids here.'});expect((await f.loop.run({...f.input,text:'hi kids'},f.progress)).text).toContain('Hi Dad');expect(f.tasks.submit).not.toHaveBeenCalled();expect(f.inspection.request).not.toHaveBeenCalled();});
 it('does not execute an unknown tool or a mutation hallucinated for an analysis request',async()=>{
  const f=fixture();f.model.turn.mockResolvedValue(call('shell',{command:'whoami'}));await f.loop.run(f.input,f.progress);expect(f.journal.step).toHaveBeenCalledWith(id,9,'run_failure',{}, {code:'TOOL_NOT_ALLOWED'});expect(f.tasks.submit).not.toHaveBeenCalled();
  f.model.turn.mockResolvedValue(call('prepare_action',{kind:'stop',scriptId:'api'}));await f.loop.run({...f.input,key:'second',text:'analisis error semrush'},f.progress);expect(f.journal.step).toHaveBeenCalledWith(id,9,'run_failure',{}, {code:'ACTION_NOT_REQUESTED'});expect(f.tasks.prepareProcess).not.toHaveBeenCalled();
 });
 it('asks confirmation for a typo action instead of directly stopping a guessed target',async()=>{const f=fixture();f.model.turn.mockResolvedValue(call('prepare_action',{kind:'stop',scriptId:'multi-check'}));const result=await f.loop.run({...f.input,text:'matikkan multi cek',replyTask:undefined},f.progress);expect(result.task?.status).toBe('awaiting_approval');expect(f.tasks.prepareProcess).toHaveBeenCalledOnce();expect(f.tasks.submit).not.toHaveBeenCalled();});
 it('cancels between model and tools without executing the proposed action',async()=>{
  const f=fixture();f.model.turn.mockImplementation(async()=>{f.loop.cancel('123');return call('prepare_action',{kind:'stop',scriptId:'api'});});
  expect((await f.loop.run({...f.input,text:'matikan api'},f.progress)).text).toContain('dihentikan');expect(f.tasks.submit).not.toHaveBeenCalled();
 });
 it('blocks approval on a question and fences workflow parent to the active project',async()=>{
  const f=fixture();f.model.turn.mockResolvedValue(call('approve_pending',{}));expect((await f.loop.run(f.input,f.progress)).text).toContain('persetujuan yang jelas');expect(f.tasks.approve).not.toHaveBeenCalled();
  f.tasks.store.get.mockResolvedValue({...f.input.replyTask,payload:{...f.input.replyTask.payload,projectId:'other'}});
  f.model.turn.mockResolvedValue(call('prepare_action',{kind:'code',scriptId:'api',parentTaskId:id}));expect((await f.loop.run({...f.input,key:'other'},f.progress)).text).toContain('project aktif berubah');expect(f.tasks.prepareWorkflow).not.toHaveBeenCalled();
 });
 it('accepts gas koding for one valid plan and refuses ambiguous pending approvals',async()=>{
  const f=fixture();f.model.turn.mockResolvedValue(call('approve_pending',{}));f.tasks.approveCoding.mockResolvedValue({...f.input.replyTask,status:'queued'});
  await f.loop.run({...f.input,text:'gas koding'},f.progress);expect(f.tasks.approveCoding).toHaveBeenCalledOnce();
  f.journal.pending.mockResolvedValue('ambiguous');f.tasks.approveCoding.mockClear();
  await f.loop.run({...f.input,text:'gas',key:'again'},f.progress);expect(f.tasks.approveCoding).not.toHaveBeenCalled();expect(f.tasks.approve).not.toHaveBeenCalled();
 });
 it('refuses replay of a persisted run after duplicate delivery',async()=>{const f=fixture();f.journal.begin.mockResolvedValue({fresh:false,run:{id,actor:'123',agent:'rdp-01',project:'bot-check',status:'interrupted'}});await f.loop.run(f.input,f.progress);expect(f.model.turn).not.toHaveBeenCalled();expect(f.tasks.submit).not.toHaveBeenCalled();});
 it('stops when project changes and bounds repeated tool calls',async()=>{const f=fixture();f.tasks.store.activeProject.mockResolvedValue('other');await f.loop.run(f.input,f.progress);expect(f.model.turn).not.toHaveBeenCalled();const g=fixture();g.model.turn.mockResolvedValue(call('files',{operation:'list_files',query:'semrush'}));const result=await g.loop.run(g.input,g.progress);expect(result.text).toContain('batas pemeriksaan');expect(g.inspection.request).toHaveBeenCalledTimes(8);});
});
describe('DeepInfra native tool-calling adapter',()=>{
 it('passes function results back as messages and accepts only one validated call per turn',async()=>{
  const request=vi.fn(async(_url:unknown,_options?:RequestInit)=>new Response(JSON.stringify({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:'call1',type:'function',function:{name:'files',arguments:'{"operation":"list_files"}'}}]}}]})));
  const model=new DeepInfraLoopModel('secret','test/model',[],request as typeof fetch);expect((await model.turn([{role:'user',content:'hello'}],[],new AbortController().signal)).call?.name).toBe('files');const body=JSON.parse(String(request.mock.calls[0]?.[1]?.body));expect(body.tool_choice).toBe('auto');
 });
 it('rejects parallel tool calls instead of executing a partial batch',async()=>{
  const tool={id:'one',type:'function',function:{name:'files',arguments:'{}'}};
  const model=new DeepInfraLoopModel('key','model',[],async()=>new Response(JSON.stringify({choices:[{finish_reason:'tool_calls',message:{tool_calls:[tool,{...tool,id:'two'}]}}]})));
  await expect(model.turn([{role:'user',content:'hello'}],[],new AbortController().signal)).rejects.toThrow();
 });

});
