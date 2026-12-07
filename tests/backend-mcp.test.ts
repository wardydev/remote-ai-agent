import {createRequire} from 'node:module';
import {describe,it,expect,afterEach,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,realpath,rm,symlink} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import path from 'node:path';import os from 'node:os';import {randomUUID} from 'node:crypto';
import {ScriptRegistry} from '../apps/agent/src/script-registry.js';
import {WorkspaceManager} from '../apps/agent/src/workspace-manager.js';
import {CredentialVault} from '../apps/agent/src/credential-vault.js';
import {startBackendBridge,projectForCwd,bridgeFile} from '../apps/agent/src/backend-bridge.js';
import {callBackendBridge,mcpResponse} from '../apps/agent/src/backend-mcp.js';
const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
async function fixture(){
 const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'arkad-mcp-test-')));cleanup.push(()=>rm(dir,{recursive:true,force:true}));const project=path.join(dir,'project'),other=path.join(dir,'other');await mkdir(project);await mkdir(other);
 const file=path.join(dir,'registry.json');await writeFile(file,JSON.stringify({configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'demo',name:'Demo',path:project,scripts:[]},{id:'other',name:'Other',path:other,scripts:[]}]}));
 const registry=new ScriptRegistry(file),records=new Map(),ledger={workflow:(id:string,value?:unknown)=>{if(value!==undefined)records.set(id,structuredClone(value));return structuredClone(records.get(id));}};
 const run=vi.fn(async(_exe:string,_args:string[],_opts?:any)=> 'Rental count 3, session=synthetic-private-cookie\n__KIDS_HTTP__200');
 const manager=new WorkspaceManager(registry,ledger,new CredentialVault(dir),dir,{run});
 const put=async(id:string,projectId='demo')=>manager.execute({id:randomUUID(),actorId:'123',expiresAt:Date.now()+300000,operation:{action:'backend.put',projectId,profile:{id,name:'Rental admin',origin:'https://rental.example.test',entryPath:'/admin',purpose:'Rental records',credentialId:id,expiresAt:new Date(Date.now()+3600000).toISOString()},cookie:'session=synthetic-private-cookie'}});
 await put('rently-backend');const bridge=await startBackendBridge(registry,manager,dir,'123');cleanup.push(()=>bridge.close());return{dir,project,other,registry,manager,bridge,run,put};
}
describe('local backend bridge and Codex MCP',()=>{
 it('discovers Agent connections by CLI cwd and fetches with injected cookies',async()=>{
  const f=await fixture();const list=await callBackendBridge(f.bridge.file,f.project,{action:'connections'});expect(list).toMatchObject({ok:true,data:{activeProject:'demo',connections:[{id:'rently-backend'}]}});expect(JSON.stringify(list)).not.toContain('synthetic-private-cookie');
  const result=await callBackendBridge(f.bridge.file,f.project,{action:'request',connectionId:'rently-backend',path:'/reports',method:'GET'});expect(result).toMatchObject({ok:true,data:{status:200}});expect(JSON.stringify(result)).not.toContain('synthetic-private-cookie');expect(f.run.mock.calls[0]?.[2]?.stdin).toContain('synthetic-private-cookie');expect(JSON.stringify(f.run.mock.calls[0]?.[1])).not.toContain('synthetic-private-cookie');
 });
 it('keeps projects separate, rejects cwd escapes and cross-origin requests',async()=>{
  const f=await fixture(),nested=path.join(f.project,'src');await mkdir(nested);expect(await projectForCwd(f.registry,nested)).toBe('demo');
  expect(await callBackendBridge(f.bridge.file,f.other,{action:'connections'})).toMatchObject({ok:true,data:{activeProject:'other',connections:[]}});
  expect(await callBackendBridge(f.bridge.file,f.other,{action:'request',connectionId:'rently-backend',path:'/',method:'GET'})).toMatchObject({ok:false,code:'BACKEND_NOT_FOUND'});
  expect(await callBackendBridge(f.bridge.file,f.dir,{action:'connections'})).toMatchObject({ok:false,code:'MCP_WORKSPACE_NOT_REGISTERED'});
  await symlink(f.other,path.join(f.project,'escape'));expect(await projectForCwd(f.registry,path.join(f.project,'escape'))).toBe('other');
  expect(await callBackendBridge(f.bridge.file,f.project,{action:'request',connectionId:'rently-backend',path:'//evil.example.test',method:'GET'})).toMatchObject({ok:false,code:'BACKEND_PATH_DENIED'});expect(f.run).not.toHaveBeenCalled();
 });
 it('rejects unauthenticated/browser calls and project overrides',async()=>{
  const f=await fixture(),descriptor=JSON.parse(await readFile(f.bridge.file,'utf8')),body=JSON.stringify({cwd:f.project,operation:{action:'connections'}});
  expect((await fetch(descriptor.url,{method:'POST',body})).status).toBe(401);
  expect((await fetch(descriptor.url,{method:'POST',headers:{authorization:'Bearer '+descriptor.token,origin:'https://evil.example.test'},body})).status).toBe(403);
  const bad=await fetch(descriptor.url,{method:'POST',headers:{authorization:'Bearer '+descriptor.token},body:JSON.stringify({cwd:f.project,operation:{action:'connections',projectId:'other'}})});expect(bad.status).toBe(400);
 });
 it('reloads the descriptor after Agent restart and reports unavailable Agent cleanly',async()=>{
  const f=await fixture();await f.bridge.close();expect(await callBackendBridge(f.bridge.file,f.project,{action:'connections'})).toMatchObject({ok:false,code:'BACKEND_MCP_AGENT_UNAVAILABLE'});
  const bridge=await startBackendBridge(f.registry,f.manager,f.dir,'123');cleanup.push(()=>bridge.close());expect(bridge.file).toBe(bridgeFile(f.dir));expect((await callBackendBridge(bridge.file,f.project,{action:'connections'})).ok).toBe(true);
 });
 it('routes CLI process tools only to the startup project and rejects project overrides',async()=>{
  const f=await fixture(),status=vi.fn(async(projectId:string,name:string)=>({projectId,name,status:'running'}));f.manager.processes={status} as any;
  const call=(op:any)=>callBackendBridge(f.bridge.file,f.project,op);
  const result:any=await mcpResponse({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'managed_process',arguments:{action:'process.status',name:'dev'}}},call);
  expect(result.result.isError).toBe(false);expect(status).toHaveBeenCalledWith('demo','dev');
  const denied:any=await mcpResponse({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'managed_process',arguments:{action:'process.stop',projectId:'other',name:'dev'}}},call);expect(denied.error.code).toBe(-32602);expect(status).toHaveBeenCalledOnce();
 });
 it('does not expose process mutations through MCP in native Mini App chats',async()=>{
  const call=vi.fn(async()=>({ok:true,code:'OK',data:{instructions:'context'}}));
  const list:any=await mcpResponse({jsonrpc:'2.0',id:1,method:'tools/list'},call,{allowProcessMutations:false});expect(list.result.tools.some((t:any)=>t.name==='managed_process')).toBe(false);
  call.mockClear();const denied:any=await mcpResponse({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'managed_process',arguments:{action:'process.stop',name:'dev'}}},call,{allowProcessMutations:false});expect(denied.error.code).toBe(-32602);expect(call).not.toHaveBeenCalled();
 });
 it('exposes safe metadata in tool discovery, refreshes it, and rejects backend mutations',async()=>{
  const f=await fixture(),call=(op:any)=>callBackendBridge(f.bridge.file,f.project,op);
  const init:any=await mcpResponse({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},call);expect(init.result.capabilities.tools).toEqual({});
  const list:any=await mcpResponse({jsonrpc:'2.0',id:2,method:'tools/list'},call);expect(list.result.tools.map((t:any)=>t.name)).toEqual(['managed_process','backend_read','backend_connections','backend_request']);expect(JSON.stringify(list)).toContain('rently-backend');expect(JSON.stringify(list)).not.toContain('synthetic-private-cookie');
  const request:any=await mcpResponse({jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'backend_request',arguments:{connectionId:'rently-backend',path:'/reports'}}},call);expect(request.result.isError).toBe(false);
  const denied:any=await mcpResponse({jsonrpc:'2.0',id:4,method:'tools/call',params:{name:'backend_request',arguments:{connectionId:'rently-backend',path:'/',method:'POST'}}},call);expect(denied.error.code).toBe(-32602);
  const extra:any=await mcpResponse({jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'backend_connections',arguments:{projectId:'other'}}},call);expect(extra.error.code).toBe(-32602);
  await f.put('another');const fresh:any=await mcpResponse({jsonrpc:'2.0',id:6,method:'tools/call',params:{name:'backend_connections',arguments:{}}},call);expect(fresh.result.content[0].text).toContain('another');
 });
 it('reads large HTML and searches cached tables through MCP without a second request',async()=>{
  const f=await fixture();f.run.mockImplementation(async()=>'<html><title>Rentals</title><body><div>'+('noise '.repeat(50000))+'</div><table><tr><th>ID</th><th>Name</th></tr><tr><td>1942</td><td>Target rental</td></tr></table><a rel="next" href="/admin/rentals?page=2">Next</a></body></html>\n__KIDS_HTTP__200');
  const call=(op:any)=>callBackendBridge(f.bridge.file,f.project,op);
  const response:any=await mcpResponse({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'backend_request',arguments:{connectionId:'rently-backend',path:'/admin/rentals'}}},call);const page=JSON.parse(response.result.content[0].text);expect(page.ok).toBe(true);expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(13000);expect(page.data.truncated).toBe(true);
  const read:any=await mcpResponse({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'backend_read',arguments:{connectionId:'rently-backend',documentId:page.data.documentId,view:'tables',search:'1942'}}},call);const result=JSON.parse(read.result.content[0].text);expect(result.ok).toBe(true);expect(result.data.matches[0].text).toContain('Target rental');expect(f.run).toHaveBeenCalledOnce();
  const links=await call({action:'read',connectionId:'rently-backend',documentId:page.data.documentId,view:'links',offset:0,limit:5000});expect(JSON.stringify(links)).toContain('/admin/rentals?page=2');
  await f.put('rently-backend');expect(await call({action:'read',connectionId:'rently-backend',documentId:page.data.documentId,view:'text',offset:0,limit:5000})).toMatchObject({ok:false,code:'BACKEND_DOCUMENT_EXPIRED'});
 });
 it('runs the actual stdio process bound to its startup directory',async()=>{
  const f=await fixture(),entry=path.resolve('apps/agent/src/backend-mcp-entry.ts');
  const compiled=spawn(process.execPath,['--import',createRequire(import.meta.url).resolve('tsx'),entry,'--connection-file',f.bridge.file],{cwd:f.project,stdio:['pipe','pipe','pipe']});cleanup.push(async()=>{if(compiled.exitCode===null&&compiled.signalCode===null){compiled.kill();await new Promise<void>(resolve=>compiled.once('close',()=>resolve()));}});
  let stdout='',stderr='';compiled.stdout.on('data',b=>stdout+=b);compiled.stderr.on('data',b=>stderr+=b);
  compiled.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}})+'\n');compiled.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');compiled.stdin.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})+'\n');
  await vi.waitFor(()=>expect(stdout).toContain('rently-backend'));for(const line of stdout.trim().split('\n'))expect(JSON.parse(line).jsonrpc).toBe('2.0');expect(stderr).not.toContain('synthetic-private-cookie');expect(stdout).not.toContain('synthetic-private-cookie');compiled.stdin.end();
 });
});
