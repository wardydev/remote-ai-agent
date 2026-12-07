import {createServer} from 'node:http';
import {randomBytes,randomUUID,createHash,timingSafeEqual} from 'node:crypto';
import {mkdir,writeFile,readFile,rename,unlink,realpath} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {backendReadFields,workspaceActionSchema} from '@remote/protocol';
import type {ScriptRegistry} from './script-registry.js';
import type {WorkspaceManager} from './workspace-manager.js';
import {backendContext} from './backend-context.js';
import {secureDiagnosticDirectory} from './private-diagnostics.js';

export const backendMcpOperation=z.discriminatedUnion('action',[
 z.object({action:z.literal('connections')}).strict(),
 z.object({action:z.literal('process.plan'),name:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),executable:z.string().min(1).max(1000),args:z.array(z.string().max(1024)).max(32),cwd:z.string().max(1000).optional()}).strict(),
 z.object({action:z.literal('process.start'),reviewId:z.string().uuid()}).strict(),
 z.object({action:z.literal('process.stop'),name:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)}).strict(),
 z.object({action:z.literal('process.status'),name:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/).optional()}).strict(),
 z.object({action:z.literal('process.logs'),name:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)}).strict(),
 z.object({action:z.literal('read'),...backendReadFields}).strict(),
 z.object({action:z.literal('request'),connectionId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),path:z.string().startsWith('/').max(1000),method:z.enum(['GET','HEAD']).default('GET')}).strict(),
]);
export const backendBridgeRequest=z.object({cwd:z.string().min(1).max(2048),operation:backendMcpOperation}).strict();
export type BackendBridgeRequest=z.infer<typeof backendBridgeRequest>;
export type BackendBridgeResult={ok:boolean;code:string;data?:unknown};
export function bridgeFile(directory:string){return path.join(directory,'backend-mcp','connection.json');}
const normalize=(file:string)=>process.platform==='win32'?file.toLowerCase():file;
/** Bind a CLI launched in a subfolder to the closest registered project, never a model-supplied ID. */
export async function projectForCwd(registry:ScriptRegistry,cwd:string):Promise<string>{
 if(!path.isAbsolute(cwd))throw new Error('MCP_WORKSPACE_NOT_REGISTERED');
 const canonical=normalize(await realpath(cwd));const matches:Array<{id:string;root:string}>=[];
 for(const p of registry.snapshot.projects){const registered=registry.project(p.id);if(!registered)continue;
  const root=normalize(await realpath(registered.path)),relative=path.relative(root,canonical);
  if(relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)))matches.push({id:p.id,root});
 }
 matches.sort((a,b)=>b.root.length-a.root.length);
 if(!matches[0])throw new Error('MCP_WORKSPACE_NOT_REGISTERED');
 if(matches[1]?.root===matches[0].root)throw new Error('MCP_WORKSPACE_AMBIGUOUS');return matches[0].id;
}
const safeError=(error:unknown)=>error instanceof Error&&/^[A-Z0-9_]{1,80}$/.test(error.message)?error.message:'BACKEND_MCP_UNAVAILABLE';
/** Loopback-only capability bridge. The live Agent owns SQLite and the vault; stdio clients do not. */
export async function startBackendBridge(registry:ScriptRegistry,manager:WorkspaceManager,directory:string,actorId:string){
 const token=randomBytes(32).toString('hex'),file=bridgeFile(directory);let active=0,closing=false;
 const server=createServer(async(req,res)=>{
  const respond=(status:number,value:unknown)=>{if(!res.destroyed)res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(value));};
  if(req.method!=='POST'||req.url!=='/backend'||req.headers.origin){respond(403,{ok:false,code:'MCP_ACCESS_DENIED'});return;}
  const authorization=req.headers.authorization??'',hash=(v:string)=>createHash('sha256').update(v).digest();
  if(!timingSafeEqual(hash(authorization),hash('Bearer '+token))){respond(401,{ok:false,code:'MCP_ACCESS_DENIED'});return;}
  if(closing||active>=4){respond(429,{ok:false,code:'MCP_BUSY'});return;}
  active++;
  try{
   const chunks:Buffer[]=[];let bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>16384){respond(413,{ok:false,code:'MCP_REQUEST_TOO_LARGE'});return;}chunks.push(Buffer.from(chunk));}
   let input:unknown;try{input=JSON.parse(Buffer.concat(chunks).toString());}catch{respond(400,{ok:false,code:'MCP_INVALID_REQUEST'});return;}
   const parsed=backendBridgeRequest.safeParse(input);if(!parsed.success){respond(400,{ok:false,code:'MCP_INVALID_REQUEST'});return;}
   const {cwd,operation}=parsed.data,projectId=await projectForCwd(registry,cwd);
   if(operation.action==='connections'){
    const context=backendContext(projectId,manager.describe(projectId));
    // Whitelisted/redacted metadata is shared by AI Chat and CLI.
    const metadata=JSON.parse(context.split('\n')[1]!);respond(200,{ok:true,code:'OK',data:{...metadata,instructions:context}});return;
   }
   const action=workspaceActionSchema.parse({...operation,action:operation.action.startsWith('process.')?operation.action:operation.action==='read'?'backend.read':'backend.request',projectId});
   const result=await manager.execute({id:randomUUID(),actorId,expiresAt:Date.now()+300000,operation:action});respond(200,result);
  }catch(error){respond(200,{ok:false,code:safeError(error)});}finally{active--;}
 });
 server.requestTimeout=5000;server.headersTimeout=5000;server.maxConnections=16;
 await mkdir(path.dirname(file),{recursive:true,mode:0o700});await secureDiagnosticDirectory(path.dirname(file));
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const port=(server.address()as {port:number}).port,temporary=file+'.'+randomUUID()+'.tmp';
 try{await writeFile(temporary,JSON.stringify({url:`http://127.0.0.1:${port}/backend`,token})+'\n',{mode:0o600,flag:'wx'});await rename(temporary,file);}catch(error){server.close();await unlink(temporary).catch(()=>{});throw error;}
 return{file,async close(){closing=true;await new Promise<void>(resolve=>server.close(()=>resolve()));try{const current=JSON.parse(await readFile(file,'utf8'));if(current.token===token)await unlink(file);}catch{/* File absent or replaced by another Agent generation. */}}};
}
