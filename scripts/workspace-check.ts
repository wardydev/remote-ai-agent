import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {config} from 'dotenv';
import {MiniRpc} from '../apps/agent/src/mini-rpc.js';
import {workspaceTools} from '../apps/agent/src/workspace-tools.js';
config({path:process.env.ENV_FILE??'.env.agent-vps'});
const cwd=await mkdtemp(path.join(os.tmpdir(),'arkad-workspace-check-'));
const rpc=new MiniRpc(cwd,process.env.CODEX_EXECUTABLE,(_method,_params,id)=>{if(id!==undefined)rpc.answer(id,{decision:'decline'});},()=>{});
try{
 await rpc.start();const thread=await rpc.call('thread/start',{cwd,approvalPolicy:'on-request',sandbox:'read-only',dynamicTools:workspaceTools,ephemeral:true,developerInstructions:'Compatibility check only. No model turn will be started.'});
 if(!thread.thread?.id)throw new Error('THREAD_NOT_CREATED');
 console.log('WORKSPACE_NATIVE_OK: App Server menerima dynamic tools. Tidak ada turn model, perubahan login, clone, atau CloudPanel action.');
}catch(error){console.error(error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'WORKSPACE_NATIVE_FAILED');process.exitCode=1;}
finally{await rpc.close();await rm(cwd,{recursive:true,force:true});}
