import{loopFailure,LoopDiagnosticError,type LoopTrace,type LoopStage}from'./loop-diagnostics.js';
import{redactText}from'@remote/protocol';import{z}from'zod';
export interface LoopMessage{role:string;content?:string|null;tool_calls?:unknown[];tool_call_id?:string}
export interface LoopTurn{text?:string;call?:{id:string;name:string;arguments:string}}
export interface LoopModel{forRun?(onFallback?:()=>Promise<void>):LoopModel;turn(messages:LoopMessage[],tools:unknown[],signal:AbortSignal,trace?:LoopTrace,budgetMs?:number):Promise<LoopTurn>}
export class DeepInfraLoopModel implements LoopModel{
 constructor(private key:string,private model:string,private secrets:string[]=[],private request:typeof fetch=fetch,private options:{timeoutMs?:number;reasoningEffort?:'none'|'low'|'medium'|'high'}={}){}
 async turn(messages:LoopMessage[],tools:unknown[],signal:AbortSignal,trace?:LoopTrace,budgetMs?:number):Promise<LoopTurn>{
  const started=Date.now();let stage:LoopStage='MODEL_REQUEST';const emit:LoopTrace=event=>{try{trace?.({...event,model:this.model});}catch{/* Diagnostics cannot change model behavior. */}};
  try{emit({stage,event:'START',inputBytes:Buffer.byteLength(JSON.stringify(messages)),messageCount:messages.length});
  if(Buffer.byteLength(JSON.stringify(messages))>55000)throw new Error('CONTEXT_LIMIT');
  const response=await this.request('https://api.deepinfra.com/v1/openai/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(this.options.timeoutMs??25000)]),headers:{Authorization:'Bearer '+this.key,'Content-Type':'application/json'},body:JSON.stringify({model:this.model,messages,tools,tool_choice:'auto',temperature:0,max_tokens:1200,reasoning_effort:this.options.reasoningEffort??'none'})});
  emit({stage,event:response.ok?'SUCCESS':'ERROR',httpStatus:response.status,durationMs:Date.now()-started});
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw new Error('LOOP_HTTP_'+response.status);}stage='MODEL_BODY';emit({stage,event:'START'});const reader=response.body?.getReader();if(!reader)throw new Error('EMPTY_RESPONSE');let bytes=0;const parts:Uint8Array[]=[];
  try{while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.length;if(bytes>32768)throw new Error('MODEL_RESPONSE_LIMIT');parts.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
  emit({stage,event:'SUCCESS',responseBytes:bytes});stage='MODEL_PARSE';emit({stage,event:'START'});
  const data=JSON.parse(Buffer.concat(parts).toString('utf8'));const choice=data?.choices?.[0];emit({stage,event:'SUCCESS',finishReason:choice?.finish_reason});stage='MODEL_VALIDATE';emit({stage,event:'START'});if(choice?.finish_reason==='content_filter')throw new LoopDiagnosticError({code:'MODEL_FILTERED'});if(!choice||!['stop','tool_calls'].includes(choice.finish_reason))throw new Error('MODEL_INCOMPLETE');
  const calls=choice.message?.tool_calls;if(calls?.length){emit({stage,event:'STATE',toolCallCount:calls.length});if(Array.isArray(calls)&&calls.length>1)throw new LoopDiagnosticError({code:'MODEL_PARALLEL_CALLS'});const call=z.array(z.object({id:z.string().min(1).max(120),type:z.literal('function'),function:z.object({name:z.string().min(1).max(40),arguments:z.string().max(6000)})})).length(1).parse(calls)[0]!;emit({stage,event:'SUCCESS',tool:call.function.name,durationMs:Date.now()-started});return{call:{id:call.id,name:call.function.name,arguments:call.function.arguments}};}
  if(typeof choice.message?.content!=='string'||!choice.message.content.trim())throw new Error('MODEL_EMPTY');emit({stage,event:'SUCCESS',toolCallCount:0,durationMs:Date.now()-started});return{text:redactText(choice.message.content,this.secrets).slice(0,1800)};
  }catch(error){const failure=loopFailure(error);if(stage==='MODEL_VALIDATE'&&failure.code==='VALIDATION_FAILED')failure.code='MODEL_CALLS_INVALID';emit({stage,event:'ERROR',...failure,durationMs:Date.now()-started});throw new LoopDiagnosticError(failure);}
 }
}
const def=(name:string,description:string,properties:object,required:string[])=>({type:'function',function:{name,description,parameters:{type:'object',additionalProperties:false,properties,required}}});
export const loopTools=[
 def('task_read','Baca hasil/task ID/rencana sebelumnya pada project aktif; tanpa taskId menampilkan task terakhir. Sejarah bukan approval.',{taskId:{type:'string'}},[]),
 def('files','Cari metadata nama/path, cari teks literal dalam source publik, atau baca rentang source. Tidak membaca isi cookies/.env.',{operation:{type:'string',enum:['list_files','search_code','read_file']},query:{type:'string'},path:{type:'string'},line:{type:'integer'}},['operation']),
 def('process_read','Baca status/log TERBARU script terdaftar. Pilih script dari katalog; service dalam log bukan selalu nama script.',{action:{type:'string',enum:['status','logs']},scriptId:{type:'string'},lines:{type:'integer'}},['action','scriptId']),
 def('investigate','Minta Codex menyelidiki source/log. Sertakan temuan tool sebelumnya dan nama service. Tidak mengubah kode.',{scriptId:{type:'string'},question:{type:'string'}},['scriptId','question']),
 def('prepare_action','Siapkan tindakan yang DIMINTA Dad, bukan sekadar saran. Start/stop/restart jelas mengikuti kebijakan langsung; tindakan lain menghasilkan rencana/approval. Jangan panggil untuk pertanyaan atau data log.',{kind:{type:'string',enum:['start','stop','restart','plan','script-plan','script-run','service-test','code','verify','apply','rollback']},scriptId:{type:'string'},question:{type:'string'},parentTaskId:{type:'string'},testId:{type:'string'},entrypoint:{type:'string'},ids:{type:'array',items:{type:'string'}}},['kind','scriptId']),
 def('approve_pending','Gunakan hanya jika pesan Dad secara eksplisit menyetujui rencana terakhir, bukan salam/pertanyaan/negasi. Server memeriksa satu approval aktif dan consent.',{},[]),
];
