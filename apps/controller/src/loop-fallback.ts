import {setTimeout as delay} from 'node:timers/promises';
import {loopFailure,LoopDiagnosticError,type LoopTrace} from './loop-diagnostics.js';
import {validateLoopTurn} from './loop-tool-arguments.js';
import type {LoopMessage,LoopModel,LoopTurn} from './loop-model.js';

export const DEFAULT_LOOP_FALLBACK_MODEL='deepseek-ai/DeepSeek-V4.1-Flash-1017';
export interface NamedLoopModel {name:string;client:LoopModel;timeoutMs:number}
const recoverable=new Set(['REQUEST_TIMEOUT','PROVIDER_RATE_LIMIT','PROVIDER_SERVER_ERROR','EMPTY_RESPONSE','MODEL_RESPONSE_LIMIT','MODEL_JSON_INVALID','MODEL_CALLS_INVALID','MODEL_PARALLEL_CALLS','MODEL_INCOMPLETE','MODEL_EMPTY','TOOL_ARGUMENTS_INVALID','TOOL_NOT_ALLOWED','VALIDATION_FAILED']);
function eligible(error:unknown):boolean {
 const failure=loopFailure(error);
 if(failure.code==='NETWORK_ERROR')return ['ECONNRESET','EPIPE','ETIMEDOUT','UND_ERR_SOCKET','UND_ERR_HEADERS_TIMEOUT','UND_ERR_CONNECT_TIMEOUT'].includes(failure.osCode??'');
 return recoverable.has(failure.code);
}
/** Shared clients, fresh sticky selection for each run. Never executes or replays tools. */
export class FallbackLoopModel implements LoopModel {
 constructor(private primary:NamedLoopModel,private fallback:NamedLoopModel) {
  if(primary.name===fallback.name)throw new Error('Fallback must differ from primary');
 }
 forRun(onFallback?:()=>Promise<void>):LoopModel{return new FallbackRun(this.primary,this.fallback,onFallback);}
 turn(messages:LoopMessage[],tools:unknown[],signal:AbortSignal,trace?:LoopTrace,budgetMs?:number){return this.forRun().turn(messages,tools,signal,trace,budgetMs);}
}
class FallbackRun implements LoopModel {
 private switched=false;
 constructor(private primary:NamedLoopModel,private fallback:NamedLoopModel,private onFallback?:()=>Promise<void>){}
 async turn(messages:LoopMessage[],tools:unknown[],signal:AbortSignal,trace?:LoopTrace,budgetMs=50000):Promise<LoopTurn>{
  const deadline=Date.now()+budgetMs;
  const emit:LoopTrace=event=>{try{trace?.(event);}catch{/* Diagnostics do not authorize/repeat work. */}};
  const invoke=async(model:NamedLoopModel,timeoutMs:number,attempt:number)=>{
   signal.throwIfAborted();
   const remaining=Math.min(timeoutMs,deadline-Date.now());if(remaining<=0)throw new LoopDiagnosticError({code:'LOOP_CANCELLED_OR_LIMIT'});
   const attemptSignal=AbortSignal.any([signal,AbortSignal.timeout(Math.max(1,remaining))]);
   const turn=await model.client.turn(messages,tools,attemptSignal,event=>emit({...event,model:model.name,attempt,budgetMs:remaining}),remaining);
   attemptSignal.throwIfAborted();
   // Invalid proposals are rejected before AgentLoop creates any task or tool journal entry.
   emit({stage:'TOOL_ARGUMENTS',event:'START',model:model.name,attempt});
   try{validateLoopTurn(turn);}catch(error){emit({stage:'TOOL_ARGUMENTS',event:'ERROR',model:model.name,attempt,...loopFailure(error)});throw error;}
   return turn;
  };
  if(this.switched)return invoke(this.fallback,this.fallback.timeoutMs,2);
  // Reserve up to half a short remaining budget for the one allowed failover.
  const reserve=budgetMs>=2000?Math.min(this.fallback.timeoutMs,Math.floor(budgetMs/2)):0;
  try{return await invoke(this.primary,Math.min(this.primary.timeoutMs,budgetMs-reserve),1);}
  catch(error){
   if(signal.aborted||!eligible(error)||deadline-Date.now()<1000)throw error;
   this.switched=true;
   const failure=loopFailure(error);
   emit({stage:'MODEL_FALLBACK',event:'START',fromModel:this.primary.name,toModel:this.fallback.name,...failure});
   try{await this.onFallback?.();}catch{/* Telegram progress failure must not cause a retry. */}
   signal.throwIfAborted();
   // One short pause for busy/server responses; never extend the run deadline.
   const delayMs=['PROVIDER_RATE_LIMIT','PROVIDER_SERVER_ERROR'].includes(failure.code)?Math.min(500,Math.max(0,deadline-Date.now()-1000)):0;
   if(delayMs){emit({stage:'MODEL_FALLBACK',event:'STATE',delayMs});await delay(delayMs,undefined,{signal});}
   const turn=await invoke(this.fallback,this.fallback.timeoutMs,2);
   emit({stage:'MODEL_FALLBACK',event:'SUCCESS',model:this.fallback.name});return turn;
  }
 }
}
