import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { NativeProcessInspector, descendants, sameProcess, type ProcessInspector } from './processes.js';
import type { ExecutionLedger, ProcessIdentity } from './ledger.js';
import { analysisEnvironment } from './codex-execution.js';
export type SandboxCommandResult={exitCode:number|null;output:string;unknown?:boolean};
export type SandboxCommandRunner=(executable:string,args:string[],directory:string,deadline:number,taskId:string)=>Promise<SandboxCommandResult>;
export function sandboxCommandRunner(ledger:ExecutionLedger, inspector:ProcessInspector=new NativeProcessInspector(),launch:typeof spawn=spawn):SandboxCommandRunner {
 return async(executable,args,directory,deadline,taskId)=>{
  let identity:ProcessIdentity|undefined;let closed=false;let output='';let bytes=0;let exitCode:number|null=null;let child:ChildProcessWithoutNullStreams|undefined;
  ledger.analysisJob(taskId,{identity:null,directory});
  try{
   child=launch(executable,args,{cwd:directory,env:analysisEnvironment(),windowsHide:true,shell:false,detached:true,stdio:['ignore','pipe','pipe']}) as unknown as ChildProcessWithoutNullStreams;
   child.on('close',code=>{closed=true;exitCode=code;});child.on('error',()=>{closed=true;});
   const capture=(chunk:Buffer)=>{bytes+=chunk.length;if(bytes<=32768)output+=chunk.toString('utf8');};child.stdout.on('data',capture);child.stderr.on('data',capture);
   while(!closed&&Date.now()<deadline&&bytes<=32768){
    if(!identity){const list=await inspector.list();const current=list.find(value=>value.pid===child?.pid&&path.normalize(value.executable).toLowerCase()===path.normalize(executable).toLowerCase());if(current){identity=current;ledger.analysisJob(taskId,{identity,directory});}}
    await new Promise(resolve=>setTimeout(resolve,100));
   }
   if(!closed){if(!identity)return {exitCode:null,output:'',unknown:true};const list=await inspector.list();if(list.some(value=>sameProcess(value,identity!)))await inspector.stopTree(identity,descendants(identity,list));
    if((await inspector.list()).some(value=>sameProcess(value,identity!)))return {exitCode:null,output:'',unknown:true};
    ledger.clearAnalysisJob(taskId);return {exitCode:null,output:'Verifikasi dihentikan karena timeout atau batas output. Tidak diulang otomatis.'};
   }
   ledger.clearAnalysisJob(taskId);return {exitCode,output:bytes>32768?'Output melewati batas 32 KiB.':output};
  }catch{if(!child||closed){ledger.clearAnalysisJob(taskId);return {exitCode:null,output:'Verifikasi tidak dapat dijalankan.'};}return {exitCode:null,output:'',unknown:true};}
 };
}
