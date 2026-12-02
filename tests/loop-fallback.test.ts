import {probeLoopModel} from '../apps/controller/src/loop-probe.js';
import {controllerConfigSchema} from '../apps/controller/src/config.js';
import {describe,it,expect,vi} from 'vitest';
import {FallbackLoopModel} from '../apps/controller/src/loop-fallback.js';
import {LoopDiagnosticError,type LoopDiagnosticEvent} from '../apps/controller/src/loop-diagnostics.js';
import type {LoopModel,LoopMessage} from '../apps/controller/src/loop-model.js';
const input:LoopMessage[]=[{role:'user',content:'cek log bot login'}];
const signal=()=>new AbortController().signal;
const failure=(code:string)=>new LoopDiagnosticError({code});
function fixture(){
 const primary={turn:vi.fn<LoopModel['turn']>()},fallback={turn:vi.fn<LoopModel['turn']>()};
 const model=new FallbackLoopModel({name:'Qwen/primary',client:primary,timeoutMs:25000},{name:'deepseek/fallback',client:fallback,timeoutMs:25000});
 return{primary,fallback,model};
}
describe('one sticky model failover per run',()=>{
 it('resends the same conversation checkpoint and stays on fallback for that run only',async()=>{
  const f=fixture(),events:LoopDiagnosticEvent[]=[];f.primary.turn.mockRejectedValue(failure('REQUEST_TIMEOUT'));f.fallback.turn.mockResolvedValue({text:'Dad, bukti belum cukup.'});
  const checkpoint=[...input,{role:'assistant',content:null,tool_calls:[{id:'prior',type:'function',function:{name:'files',arguments:'{"operation":"list_files"}'}}]},{role:'tool',tool_call_id:'prior',content:'app/check/semrush.js'}];const before=JSON.stringify(checkpoint);const notify=vi.fn(async()=>{}),session=f.model.forRun(notify);
  await session.turn(checkpoint,[],signal(),event=>events.push(event));await session.turn(checkpoint,[],signal());
  expect(f.primary.turn).toHaveBeenCalledOnce();expect(f.fallback.turn).toHaveBeenCalledTimes(2);expect(f.fallback.turn.mock.calls[0]?.[0]).toBe(checkpoint);expect(JSON.stringify(checkpoint)).toBe(before);expect(notify).toHaveBeenCalledOnce();expect(events).toContainEqual(expect.objectContaining({stage:'MODEL_FALLBACK',event:'START',fromModel:'Qwen/primary',toModel:'deepseek/fallback',code:'REQUEST_TIMEOUT'}));
  f.primary.turn.mockResolvedValue({text:'Hi Dad'});await f.model.forRun().turn(input,[],signal());expect(f.primary.turn).toHaveBeenCalledTimes(2);expect(f.fallback.turn).toHaveBeenCalledTimes(2);
 });
 it.each(['MODEL_PARALLEL_CALLS','MODEL_JSON_INVALID','MODEL_CALLS_INVALID','MODEL_EMPTY','MODEL_INCOMPLETE'])('allows a model-level %s failure to fail over',async code=>{
  const f=fixture();f.primary.turn.mockRejectedValue(failure(code));f.fallback.turn.mockResolvedValue({text:'Dad, hasil tersedia.'});expect((await f.model.forRun().turn(input,[],signal())).text).toContain('Dad');expect(f.fallback.turn).toHaveBeenCalledOnce();
 });
 it('allows one brief busy-response delay and a fallback attempt',async()=>{
  const f=fixture();f.primary.turn.mockRejectedValue(new LoopDiagnosticError({code:'PROVIDER_RATE_LIMIT',httpStatus:429}));f.fallback.turn.mockResolvedValue({text:'Dad, siap.'});await f.model.forRun().turn(input,[],signal());expect(f.primary.turn).toHaveBeenCalledOnce();expect(f.fallback.turn).toHaveBeenCalledOnce();
 });
 it.each(['PROVIDER_AUTH_ERROR','PROVIDER_REQUEST_ERROR','PROJECT_CHANGED','AGENT_OFFLINE','EXPLICIT_APPROVAL_REQUIRED','MODEL_FILTERED','CONTEXT_LIMIT'])('does not fail over for %s',async code=>{
  const f=fixture();f.primary.turn.mockRejectedValue(failure(code));await expect(f.model.forRun().turn(input,[],signal())).rejects.toMatchObject({message:code});expect(f.fallback.turn).not.toHaveBeenCalled();
 });
 it('validates malformed tool arguments before any proposal is returned for execution',async()=>{
  const f=fixture();f.primary.turn.mockResolvedValue({call:{id:'bad',name:'process_read',arguments:'{"action":"logs","scriptId":"api","lines":"PRIVATE_VALUE"}'}});f.fallback.turn.mockResolvedValue({call:{id:'good',name:'process_read',arguments:'{"action":"logs","scriptId":"api","lines":10}'}});const turn=await f.model.forRun().turn(input,[],signal());expect(turn.call?.id).toBe('good');expect(f.fallback.turn.mock.calls[0]?.[0]).toEqual(input);
 });
 it('does not call a third model or restart the primary if fallback fails',async()=>{
  const f=fixture();f.primary.turn.mockRejectedValue(failure('REQUEST_TIMEOUT'));f.fallback.turn.mockRejectedValue(failure('MODEL_EMPTY'));await expect(f.model.forRun().turn(input,[],signal())).rejects.toMatchObject({message:'MODEL_EMPTY'});expect(f.primary.turn).toHaveBeenCalledOnce();expect(f.fallback.turn).toHaveBeenCalledOnce();
 });
 it('does not retry cancellation or an exhausted run budget',async()=>{
  const f=fixture(),abort=new AbortController();f.primary.turn.mockImplementation(async()=>{abort.abort();throw failure('REQUEST_TIMEOUT');});await expect(f.model.forRun().turn(input,[],abort.signal)).rejects.toThrow();expect(f.fallback.turn).not.toHaveBeenCalled();
  f.primary.turn.mockRejectedValue(failure('REQUEST_TIMEOUT'));await expect(f.model.forRun().turn(input,[],signal(),undefined,1)).rejects.toThrow();expect(f.fallback.turn).not.toHaveBeenCalled();
 });
 it('reserves time for fallback and caps each request inside the current turn budget',async()=>{
  const f=fixture();f.primary.turn.mockRejectedValue(failure('REQUEST_TIMEOUT'));f.fallback.turn.mockResolvedValue({text:'Dad, siap.'});await f.model.forRun().turn(input,[],signal(),undefined,30000);expect(f.primary.turn.mock.calls[0]?.[4]).toBeLessThanOrEqual(15000);expect(f.fallback.turn.mock.calls[0]?.[4]).toBeLessThanOrEqual(25000);
 });
 it('aborts a slow primary at its request deadline, then calls fallback once',async()=>{
  const primary={turn:vi.fn<LoopModel['turn']>(async(_messages,_tools,requestSignal)=>new Promise((_resolve,reject)=>{requestSignal.addEventListener('abort',()=>reject(requestSignal.reason),{once:true});}))};const fallback={turn:vi.fn<LoopModel['turn']>(async()=>({text:'Dad, fallback siap.'}))};
  const model=new FallbackLoopModel({name:'test/primary',client:primary,timeoutMs:20},{name:'test/fallback',client:fallback,timeoutMs:1000});expect((await model.forRun().turn(input,[],signal(),undefined,5000)).text).toContain('fallback');expect(fallback.turn).toHaveBeenCalledOnce();
 });
});

describe('fallback configuration gate',()=>{
 const base={AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(40),TELEGRAM_OWNER_ID:'123',TASKS_ENABLED:'true',DEEPINFRA_API_KEY:'private-key',DEEPINFRA_INTENT_ENABLED:'true'};
 it('keeps fallback disabled until the operator enables a tested model',()=>{expect(controllerConfigSchema.parse(base).AGENT_LOOP_FALLBACK_ENABLED).toBe('false');expect(controllerConfigSchema.parse({...base,AGENT_LOOP_FALLBACK_ENABLED:'true'}).AGENT_LOOP_FALLBACK_MODEL).toBe('deepseek-ai/DeepSeek-V4.1-Flash-1017');});
 it('rejects a duplicate model or an inactive loop',()=>{expect(controllerConfigSchema.safeParse({...base,AGENT_LOOP_FALLBACK_ENABLED:'true',AGENT_LOOP_FALLBACK_MODEL:'Qwen/Qwen3.6-35B-A3B'}).success).toBe(false);expect(controllerConfigSchema.safeParse({...base,AGENT_LOOP_FALLBACK_ENABLED:'true',AGENT_LOOP_ENABLED:'false'}).success).toBe(false);});
});

describe('synthetic compatibility gate',()=>{
 it('requires a tool response to be consumed and a final answer before declaring round-trip readiness',async()=>{
  const client={turn:vi.fn<LoopModel['turn']>().mockResolvedValueOnce({call:{id:'check1',name:'files',arguments:'{"operation":"list_files","query":"semrush"}'}}).mockResolvedValueOnce({text:'Dad, app/check/semrush.js ditemukan.'})};
  expect(await probeLoopModel(client,true)).toEqual({toolCallingReady:true,roundTripReady:true,noToolExecuted:true});expect(client.turn).toHaveBeenCalledTimes(2);const toolMessage=client.turn.mock.calls[1]?.[0].at(-1);expect(toolMessage).toMatchObject({role:'tool',tool_call_id:'check1'});expect(toolMessage?.content).toContain('synthetic fixture');
 });
 it('does not pass a prose-only response or repeated tool call as a working round trip',async()=>{
  const call={call:{id:'call1',name:'files',arguments:'{"operation":"list_files","query":"semrush"}'}};const client={turn:vi.fn<LoopModel['turn']>().mockResolvedValueOnce({text:'Hello!'})};expect((await probeLoopModel(client,true)).roundTripReady).toBe(false);expect(client.turn).toHaveBeenCalledOnce();
  client.turn.mockReset().mockResolvedValue(call);expect((await probeLoopModel(client,true)).roundTripReady).toBe(false);expect(client.turn).toHaveBeenCalledTimes(2);
 });
});
