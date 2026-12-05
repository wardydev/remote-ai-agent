import { mkdtemp,rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from 'dotenv';
import { MiniRpc } from '../apps/agent/src/mini-rpc.js';
config({path:process.env.ENV_FILE??'.env.agent'});
const directory=await mkdtemp(path.join(os.tmpdir(),'arkad-mini-check-'));
const seen=new Set<string>();let output='';
const rpc=new MiniRpc(directory,process.env.CODEX_EXECUTABLE,(method,params,id)=>{
  if(id!==undefined){rpc.answer(id,{decision:'decline'});return;}
  if(method==='process/outputDelta'){output+=Buffer.from(params.deltaBase64,'base64').toString();if(output.length>4096)output=output.slice(-4096);}
  if(method==='process/exited')seen.add(params.processHandle);
},()=>{});
try {
  await rpc.start();
  for(const tty of [false,true]){
    const handle=tty?'pty':'process';output='';
    const source=tty?'process.stdout.write("ARKAD_NATIVE_READY");process.stdin.on("data",b=>{if(b.toString().includes("ARKAD_PING"))process.stdout.write("ARKAD_NATIVE_ECHO")});setInterval(()=>{},1000)':'process.stdout.write("ARKAD_NATIVE_OK");setTimeout(()=>process.exit(0),200)';
    await rpc.call('process/spawn',{processHandle:handle,command:[process.execPath,'-e',source],cwd:directory,tty,streamStdoutStderr:true,streamStdin:true,timeoutMs:30000,outputBytesCap:4096,...(tty?{size:{cols:80,rows:24}}:{})});
    async function waitFor(predicate:()=>boolean){const deadline=Date.now()+8000;while(!predicate()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,30));if(!predicate())throw new Error('NATIVE_CHECK_TIMEOUT');}
    if(tty){await waitFor(()=>output.includes('ARKAD_NATIVE_READY'));await rpc.call('process/resizePty',{processHandle:handle,size:{cols:90,rows:25}});await rpc.call('process/writeStdin',{processHandle:handle,deltaBase64:Buffer.from('ARKAD_PING\r').toString('base64')});await waitFor(()=>output.includes('ARKAD_NATIVE_ECHO'));await rpc.call('process/kill',{processHandle:handle});}
    await waitFor(()=>seen.has(handle));
    const passed=output.includes(tty?'ARKAD_NATIVE_ECHO':'ARKAD_NATIVE_OK');console.log(JSON.stringify({stage:tty?'NATIVE_PTY':'NATIVE_PROCESS',passed,...(tty?{stdin:true,resize:true,kill:true}:{})}));if(!passed)throw new Error('NATIVE_CHECK_FAILED');
  }
  console.log('MINI_NATIVE_OK: App Server dan PTY siap. Tidak ada model, login, project aktif, commit atau push yang dijalankan.');
}catch(error){console.error(JSON.stringify({passed:false,code:error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'NATIVE_UNAVAILABLE',platform:process.platform}));process.exitCode=1;}
finally{try{await rpc.close();await rm(directory,{recursive:true,force:true});}catch{console.error('NATIVE_CHECK_CLEANUP_UNVERIFIED: periksa proses lokal sebelum mengulang.');process.exitCode=1;}}
