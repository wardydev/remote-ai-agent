import { spawn,type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync,rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { CodexAuthProgress } from '@remote/protocol';
import { secureDiagnosticDirectory } from './private-diagnostics.js';
import { analysisArguments,analysisEnvironment } from './codex-execution.js';
import { resolveCodexExecutable } from './codex-usage.js';
import { AuthRpcError } from './codex-auth-rpc.js';
import { NativeProcessInspector,sameProcess,descendants,type ProcessInspector } from './processes.js';
import type { ProcessIdentity } from './ledger.js';
import { classifyAnalysisFailure } from './analysis-diagnostics.js';
export async function probeCodexModel(options:{executable?:string;credentialStore?:'file'|'auto'|'keyring';signal:AbortSignal;deadline:number;onIdentity:(identity:ProcessIdentity)=>void;inspector?:ProcessInspector;launch?:typeof spawn}):Promise<CodexAuthProgress['code']>{
 const inspector=options.inspector??new NativeProcessInspector();const launch=options.launch??spawn;const directory=mkdtempSync(path.join(os.tmpdir(),'remote-codex-probe-'));
 let child:ChildProcessWithoutNullStreams|undefined;let identity:ProcessIdentity|undefined;let closed=false;let exit:number|null=null;let failed=false;let report='';let buffer='';let diagnostics='';let eventDiagnostics='';let bytes=0;
 const decoder=new StringDecoder('utf8');const parse=(line:string)=>{try{const event=JSON.parse(line);if(event.type==='item.completed'&&event.item?.type==='agent_message'&&typeof event.item.text==='string')report=event.item.text;
  if(event.type==='turn.failed')failed=true;
  if(event.type==='error'||event.type==='turn.failed'){const message=event.message??event.error?.message; if(typeof message==='string')eventDiagnostics=(eventDiagnostics+message+'\n').slice(-8192);}}catch{}};
 try{
  await secureDiagnosticDirectory(directory);
  const executable=resolveCodexExecutable(options.executable);
  child=launch(executable,analysisArguments(options.credentialStore, process.env, process.platform, { workspace: directory }),{shell:false,windowsHide:true,detached:true,cwd:directory,env:analysisEnvironment(),stdio:['pipe','pipe','pipe']}) as ChildProcessWithoutNullStreams;
  child.on('error',()=>{failed=true;});child.on('close',code=>{closed=true;exit=code;});child.stdin.on('error',()=>{failed=true;});
  child.stdout.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>1_048_576){failed=true;return;}buffer+=decoder.write(chunk);let index:number;while((index=buffer.indexOf('\n'))>=0){parse(buffer.slice(0,index));buffer=buffer.slice(index+1);}});
  child.stderr.on('data',(chunk:Buffer)=>{bytes+=chunk.length;diagnostics=(diagnostics+chunk.toString('utf8')).slice(-8192);});
  for(let attempt=0;attempt<3&&!closed;attempt++){
   const list=await inspector.list();const found=list.find(value=>value.pid===child?.pid&&(!path.isAbsolute(executable)||path.normalize(value.executable).toLowerCase()===path.normalize(executable).toLowerCase()));
   if(found){identity=found;options.onIdentity(found);break;}await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!identity)throw new AuthRpcError(closed?'TEST_FAILED':'PROCESS_UNKNOWN');
  child.stdin.end('Balas tepat OK. Jangan menggunakan tools, membuka file, menjalankan perintah, atau mengubah apa pun.');
  while(!closed&&!options.signal.aborted&&bytes<=1_048_576&&Date.now()<options.deadline)await new Promise(resolve=>setTimeout(resolve,100));
  if(options.signal.aborted)throw new AuthRpcError('CANCELLED');
  if(!closed)return 'TEST_FAILED';
  buffer+=decoder.end();if(buffer.trim())parse(buffer.trim());
  if(exit===0&&!failed&&report.trim()==='OK')return 'OK';
  const {reason}=classifyAnalysisFailure({exitCode:exit,diagnostics,eventDiagnostics,overflow:bytes>1_048_576});
  if(reason==='AUTHENTICATION')return 'NOT_AUTHENTICATED';
  return ['RATE_LIMIT','CONFIGURATION','POLICY','NETWORK','SANDBOX_SETUP','SANDBOX_UNSUPPORTED','FILESYSTEM_ACCESS','UPSTREAM_DENIED','MODEL_UNAVAILABLE','TLS'].includes(reason)?reason as CodexAuthProgress['code']:'TEST_FAILED';
 }finally{
  if(child&&!closed){child.stdin.end();await new Promise(resolve=>setTimeout(resolve,300));
   if(!closed){if(!identity)throw new AuthRpcError('PROCESS_UNKNOWN');const list=await inspector.list();if(list.some(value=>sameProcess(value,identity!)))await inspector.stopTree(identity,descendants(identity,list));
    const after=await inspector.list();if(after.some(value=>sameProcess(value,identity!)))throw new AuthRpcError('PROCESS_UNKNOWN');}
  }
  rmSync(directory,{recursive:true,force:true});
 }
}
