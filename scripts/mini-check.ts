import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {config} from 'dotenv';
import {NativeTerminal} from '../apps/agent/src/native-terminal.js';
config({path:process.env.ENV_FILE??'.env.agent'});
const directory=await mkdtemp(path.join(os.tmpdir(),'arkad-direct-pty-')),terminal=new NativeTerminal(directory);let output='',ended=false;
async function waitFor(predicate:()=>boolean){const deadline=Date.now()+15000;while(!predicate()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,40));if(!predicate())throw new Error('NATIVE_CHECK_TIMEOUT');}
try{
 await terminal.start(bytes=>{output=(output+bytes.toString()).slice(-16000);},()=>{ended=true;},()=>{});
 terminal.resize(90,25);
 // Construct the marker in the shell so echoed input cannot produce a false pass.
 terminal.write(process.platform==='win32'?"Write-Output ('ARKAD_DIRECT_' + 'PTY_OK')\r":"printf '%s%s\\n' ARKAD_DIRECT_ PTY_OK\r");
 await waitFor(()=>output.includes('ARKAD_DIRECT_PTY_OK'));await terminal.close();await waitFor(()=>ended);
 console.log(JSON.stringify({stage:'DIRECT_PTY',passed:true,stdin:true,resize:true,kill:true,platform:process.platform}));
 console.log('MINI_NATIVE_OK: PTY langsung siap; tanpa App Server, model, login, commit atau push.');
}catch{console.error('DIRECT_PTY_CHECK_FAILED: periksa shell, dependency node-pty dan proses Agent lokal.');process.exitCode=1;}
finally{try{await terminal.close();}catch{console.error('NATIVE_CHECK_CLEANUP_UNVERIFIED');process.exitCode=1;}await rm(directory,{recursive:true,force:true});}
