import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import path from 'node:path';
import { descendants, NativeProcessInspector, sameProcess, type ProcessInspector } from './processes.js';
import type { ExecutionLedger, ProcessIdentity } from './ledger.js';
import { workerEnvironment } from './supervisor.js';
export interface OneShotOutcome {exitCode:number|null;status:'completed'|'failed'|'timeout'|'cancelled'|'unknown';output:string}
export type OneShotProcess=(taskId:string,executable:string,args:string[],cwd:string,deadline:number,signal:AbortSignal)=>Promise<OneShotOutcome>;
export function oneShotProcess(ledger:ExecutionLedger,inspector:ProcessInspector=new NativeProcessInspector(),launch:typeof spawn=spawn):OneShotProcess {
 return async(taskId,executable,args,cwd,deadline,signal)=>{
  let child:ChildProcess|undefined;let identity:ProcessIdentity|undefined;const captured=new Map<string,ProcessIdentity>();let closed=false;let exitCode:number|null=null;let spawnFailed=false;let output='';let bytes=0;
  const outDecoder=new StringDecoder('utf8'),errDecoder=new StringDecoder('utf8');
  ledger.analysisJob(taskId,{identity:null,directory:cwd});
  const remember=(list:ProcessIdentity[])=>{if(!identity&&!closed&&child?.pid&&child.exitCode==null){const current=list.find(value=>value.pid===child!.pid&&path.normalize(value.executable).toLowerCase()===path.normalize(executable).toLowerCase());if(current){identity=current;ledger.analysisJob(taskId,{identity,directory:cwd});}}if(identity&&list.some(value=>sameProcess(value,identity!)))for(const member of descendants(identity,list))captured.set(member.pid+':'+member.createdAt,member);if(identity)ledger.analysisJob(taskId,{identity,directory:cwd,children:[...captured.values()]});};
  try{
   if(signal.aborted){ledger.clearAnalysisJob(taskId);return{exitCode:null,status:'cancelled',output:''};}
   child=launch(executable,args,{cwd,env:workerEnvironment(),shell:false,windowsHide:true,detached:true,stdio:['ignore','pipe','pipe']});
   child.once('error',()=>{spawnFailed=true;closed=true;});child.once('close',code=>{exitCode=code;closed=true;});
   child.stdout!.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes<=131072)output+=outDecoder.write(chunk);});
   child.stderr!.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes<=131072)output+=errDecoder.write(chunk);});
   while(!closed&&!signal.aborted&&Date.now()<deadline&&bytes<=131072){remember(await inspector.list());await new Promise(resolve=>setTimeout(resolve,100));}
   output+=outDecoder.end()+errDecoder.end();
   const members=()=>[...(identity?[identity]:[]),...captured.values()];
   if(!closed){
    if(!identity)return{exitCode:null,status:'unknown',output:''};
    const list=await inspector.list();remember(list);
    await inspector.stopTree(identity,[...captured.values()]);
    const remaining=await inspector.list();if(members().some(member=>remaining.some(value=>sameProcess(value,member))))return{exitCode:null,status:'unknown',output:''};
    ledger.clearAnalysisJob(taskId);return{exitCode:null,status:signal.aborted?'cancelled':'timeout',output};
   }
   if(spawnFailed){ledger.clearAnalysisJob(taskId);return{exitCode:null,status:'failed',output:'Proses tidak dapat dimulai.'};}
   // A detached descendant can outlive a successful root. Do not claim the
   // operation finished or kill a successful browser session automatically.
   if(captured.size){const observed=await inspector.list();if([...captured.values()].some(member=>observed.some(value=>sameProcess(value,member))))return{exitCode,status:'unknown',output:''};}
   ledger.clearAnalysisJob(taskId);return{exitCode,status:exitCode===0?'completed':'failed',output:bytes>131072?'Batas output terlampaui.':output};
  }catch{
   if(!child||spawnFailed){ledger.clearAnalysisJob(taskId);return{exitCode:null,status:'failed',output:'Proses tidak dapat dimulai.'};}
   return{exitCode:null,status:'unknown',output:''};
  }
 };
}
