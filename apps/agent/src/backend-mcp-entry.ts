import {createInterface} from 'node:readline';
import path from 'node:path';
import {callBackendBridge,mcpResponse} from './backend-mcp.js';
// stdout is exclusively MCP JSON-RPC. No dotenv, cookie, token, or diagnostic logging here.
const args=process.argv.slice(2),file=args[0]==='--connection-file'&&args.length===2?args[1]:undefined;
if(!file||!path.isAbsolute(file)){process.stderr.write('BACKEND_MCP_CONFIGURATION_REQUIRED\n');process.exit(1);}
const cwd=process.cwd();let pending=0;
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
lines.on('line',line=>{
 if(Buffer.byteLength(line)>65536||pending>=8){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Request limit exceeded'}})+'\n');return;}
 let message:unknown;try{message=JSON.parse(line);}catch{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');return;}
 pending++;void mcpResponse(message,operation=>callBackendBridge(file,cwd,operation),{allowProcessMutations:process.env.ARKAD_MCP_ALLOW_PROCESS_MUTATIONS!=='false'}).then(value=>{if(value)process.stdout.write(JSON.stringify(value)+'\n');}).catch(()=>{const id=(message as any)?.id;if(id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result:{content:[{type:'text',text:'BACKEND_MCP_UNAVAILABLE'}],isError:true}})+'\n');}).finally(()=>pending--);
});
