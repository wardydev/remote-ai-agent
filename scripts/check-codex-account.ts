import {config} from 'dotenv';
import {resolveCodexExecutable} from '../apps/agent/src/codex-usage.js';
import {CodexAuthRpc,authError} from '../apps/agent/src/codex-auth-rpc.js';
config({path:process.env.ENV_FILE??'.env.agent'});
let rpc:CodexAuthRpc|undefined;
try{
 const executable=resolveCodexExecutable(process.env.CODEX_EXECUTABLE);
 rpc=new CodexAuthRpc(executable);let identityVerified=false;
 await rpc.start(()=>{identityVerified=true;});
 const response=await rpc.request('account/read',{refreshToken:false}) as {account?:{type?:string}|null};
 console.log(JSON.stringify({executable,identityVerified,authenticated:response?.account?.type==='chatgpt',credentialStore:rpc.credentialStore,noModel:true}));
}catch(error){console.error(JSON.stringify({code:error instanceof Error&&error.message==='CODEX_NOT_FOUND'?'CODEX_NOT_FOUND':authError(error),noModel:true}));process.exitCode=1;}
finally{try{await rpc?.close();}catch{console.error('PROCESS_UNKNOWN: inspect owned Codex processes before local recovery.');process.exitCode=1;}}
