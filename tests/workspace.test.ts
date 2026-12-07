import {createServer} from 'node:https';
import {describe,it,expect,vi,afterEach} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,realpath,symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {BACKEND_DOWNLOAD_BYTES} from '../apps/agent/src/backend-documents.js';
import {WorkspaceManager,backendUrl,runCommand} from '../apps/agent/src/workspace-manager.js';
import {ScriptRegistry} from '../apps/agent/src/script-registry.js';
import {CredentialVault} from '../apps/agent/src/credential-vault.js';
import {WorkspaceService} from '../apps/controller/src/workspace-service.js';
import {parseWorkspaceTool} from '../apps/agent/src/workspace-tools.js';
import {controllerConfigSchema} from '../apps/controller/src/config.js';
import {type WorkspaceAction,type WorkspaceRequest} from '../packages/protocol/src/index.js';
const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
async function fixture(){
 const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'arkad-workspace-')));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
 const root=path.join(dir,'workspaces'),project=path.join(root,'demo');await mkdir(project,{recursive:true});
 const file=path.join(dir,'registry.json');await writeFile(file,JSON.stringify({configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'demo',name:'Demo',path:project,scripts:[]}]}));
 const registry=new ScriptRegistry(file),rows=new Map<string,any>(),ledger={workflow:(key:string,value?:unknown)=>{if(value!==undefined)rows.set(key,structuredClone(value));return rows.get(key);}};
 const run=vi.fn(async(exe:string,args:string[],opts?:any):Promise<string>=>{if(exe==='curl')return 'service ID 1942\n__KIDS_HTTP__200';if(exe==='git'&&args[0]==='clone'){await mkdir(args.at(-1)!,{recursive:true});await writeFile(path.join(args.at(-1)!,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));}return '';});
 const vault=new CredentialVault(dir),manager=new WorkspaceManager(registry,ledger,vault,root,{run});
 const execute=(operation:WorkspaceAction,id=randomUUID())=>manager.execute({id,actorId:'123',expiresAt:Date.now()+300000,operation});
 return{dir,root,project,file,registry,ledger,rows,run,vault,manager,execute};
}
const profile={id:'admin',name:'Backend admin',origin:'https://backend.example.test',entryPath:'/',purpose:'List service IDs',credentialId:'backend-admin',expiresAt:new Date(Date.now()+2*86400000).toISOString()};
describe('workspace provisioning and backend credentials',()=>{
 it('plans without cloning then registers a clone atomically, publishes it, and consumes review once',async()=>{
  const f=await fixture();f.manager.changed=vi.fn();const plan=await f.execute({action:'project.plan',project:{id:'second',name:'Second',source:'github',location:'https://github.com/example/service.git'}});expect(plan.ok).toBe(true);expect(f.run).not.toHaveBeenCalled();expect(f.registry.project('second')).toBeUndefined();
  const apply=await f.execute({action:'project.apply',reviewId:(plan.data as any).reviewId});expect(apply).toMatchObject({ok:true,data:{codeReady:true,runtimeReady:false,runtime:'node',scripts:['test']}});expect(new ScriptRegistry(f.file).project('second')?.path).toBe(path.join(f.root,'second'));expect(f.manager.changed).toHaveBeenCalledOnce();
  expect((await f.execute({action:'project.apply',reviewId:(plan.data as any).reviewId})).code).toBe('REVIEW_EXPIRED');expect(f.run.mock.calls.filter(c=>c[1][0]==='clone')).toHaveLength(1);
 });
 it('rejects unrelated folders, symlink escapes, credential URLs and existing destinations',async()=>{
  const f=await fixture();const outside=path.join(f.dir,'outside');await mkdir(outside);await symlink(outside,path.join(f.root,'escape'));
  for(const location of [outside,path.join(f.root,'escape')])expect((await f.execute({action:'project.plan',project:{id:'bad',name:'Bad',source:'folder',location}})).code).toBe('WORKSPACE_PATH_DENIED');
  expect((await f.execute({action:'project.plan',project:{id:'bad',name:'Bad',source:'github',location:'https://token@github.com/a/b'}})).code).toBe('GITHUB_URL_REQUIRED');
  expect((await f.execute({action:'project.plan',project:{id:'demo',name:'Bad',source:'folder',location:f.project}})).code).toBe('PROJECT_EXISTS');
 });
 it('does not replay an interrupted operation or changed command ID',async()=>{
  const f=await fixture(),id=randomUUID(),request:WorkspaceRequest={id,actorId:'123',expiresAt:Date.now()+300000,operation:{action:'status'}};
  const first=await f.manager.execute(request);expect(await f.manager.execute(request)).toEqual(first);expect((await f.manager.execute({...request,actorId:'999'})).code).toBe('REQUEST_ID_CONFLICT');
  f.rows.set('workspace:request:'+id,{status:'started',fingerprint:f.rows.get('workspace:request:'+id).fingerprint});expect((await f.manager.execute(request)).code).toBe('OPERATION_INTERRUPTED_NO_RETRY');
 });
 it('encrypts cookies and uses stdin for curl, redacts reflected values, and never follows redirects',async()=>{
  const f=await fixture(),cookie='session=private-session-value; other=private-other';
  expect((await f.execute({action:'backend.put',projectId:'demo',profile,cookie})).ok).toBe(true);
  const stored=(await Promise.all((await readdir(path.join(f.dir,'service-credentials'))).map(name=>readFile(path.join(f.dir,'service-credentials',name),'utf8')))).join('');expect(stored).not.toContain('private-session-value');expect(JSON.stringify([...f.rows])).not.toContain('private-session-value');
  f.run.mockImplementation(async()=> 'session=private-session-value; private-other\n__KIDS_HTTP__200');
  const result=await f.execute({action:'backend.request',projectId:'demo',connectionId:'admin',path:'/services?q=PNGTree',method:'GET'});expect(result).toMatchObject({ok:true,data:{status:200,redirectFollowed:false}});expect(JSON.stringify(result)).not.toContain('private-session-value');
  const call=f.run.mock.calls.at(-1)!;expect(call[0]).toBe('curl');expect(call[1]).not.toContain('--location');expect(JSON.stringify(call[1])).not.toContain(cookie);expect(call[2].stdin).toContain(cookie);expect(JSON.stringify([...f.rows])).not.toContain('private-session-value');
 });
 it('fetches real HTTPS pages with curl and discovers a service ID through a link',async()=>{
  const f=await fixture(),cert=path.join(f.dir,'cert.pem'),key=path.join(f.dir,'key.pem');
  await runCommand('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-days','1']);
  const cookies:string[]=[],server=createServer({key:await readFile(key),cert:await readFile(cert)},(req,res)=>{cookies.push(req.headers.cookie??'');if(req.url==='/too-large'){res.writeHead(200,{'Content-Length':BACKEND_DOWNLOAD_BYTES+1024});res.end('declared oversized response');return;}if(req.url==='/large'){res.setHeader('Content-Type','text/html');res.end('<html><body>'+('<div>Navigation filler</div>'.repeat(12000))+'<table><tr><th>ID</th><th>Name</th></tr><tr><td>1942</td><td>Verified report</td></tr></table></body></html>');return;}if(req.url==='/redirect'){res.writeHead(302,{Location:'https://outside.example.test/'});res.end();return;}res.setHeader('Content-Type','text/html');res.end(req.url==='/services'?'<table><tr><td>PNGTree</td><td>1942</td></tr></table>':'<a href="/services">Services</a>');});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cleanup.push(()=>new Promise<void>(resolve=>server.close(()=>resolve())));const port=(server.address()as any).port;
  const manager=new WorkspaceManager(f.registry,f.ledger,f.vault,f.root,{run:(exe,args,opts)=>runCommand(exe,exe==='curl'?[...args,'--cacert',cert,'--resolve',`localhost:${port}:127.0.0.1`]:args,opts)});
  const execute=(operation:WorkspaceAction)=>manager.execute({id:randomUUID(),actorId:'123',expiresAt:Date.now()+300000,operation});
  expect((await execute({action:'backend.put',projectId:'demo',profile:{...profile,origin:`https://localhost:${port}`},cookie:'session=synthetic-test-cookie'})).ok).toBe(true);
  const home=await execute({action:'backend.request',projectId:'demo',connectionId:'admin',path:'/',method:'GET'});expect(home).toMatchObject({ok:true,data:{status:200}});expect((home.data as any).links).toContainEqual(expect.objectContaining({href:'/services',sameOrigin:true}));
  const list=await execute({action:'backend.request',projectId:'demo',connectionId:'admin',path:'/services',method:'GET'});expect((list.data as any).text).toContain('1942');expect(cookies).toEqual(['session=synthetic-test-cookie','session=synthetic-test-cookie']);
  const large=await execute({action:'backend.request',projectId:'demo',connectionId:'admin',path:'/large',method:'GET'});expect(large).toMatchObject({ok:true,data:{truncated:true}});expect(Buffer.byteLength(JSON.stringify(large))).toBeLessThan(13000);const before=cookies.length;
  const found=await execute({action:'backend.read',projectId:'demo',connectionId:'admin',documentId:(large.data as any).documentId,view:'tables',offset:0,limit:5000,search:'1942'});expect(found.ok).toBe(true);expect(JSON.stringify(found)).toContain('Verified report');expect(cookies).toHaveLength(before);
  const oversized=await execute({action:'backend.request',projectId:'demo',connectionId:'admin',path:'/too-large',method:'GET'});expect(oversized).toMatchObject({ok:false,code:'BACKEND_DOWNLOAD_TOO_LARGE'});
  const redirect=await execute({action:'backend.request',projectId:'demo',connectionId:'admin',path:'/redirect',method:'GET'});expect(redirect).toMatchObject({ok:true,data:{status:302,redirectFollowed:false}});expect(cookies).toHaveLength(5);
 });
 it('reports Cloudflare challenge evidence without retrying or treating it as application data',async()=>{
  const f=await fixture();await f.execute({action:'backend.put',projectId:'demo',profile,cookie:'session=private-cookie'});
  f.run.mockImplementation(async()=>'<html><script src="/cdn-cgi/challenge-platform/x"></script>Enable JavaScript and cookies</html>\n__KIDS_HTTP__403');
  expect(await f.execute({action:'backend.request',projectId:'demo',connectionId:'admin',path:'/',method:'GET'})).toMatchObject({ok:true,data:{status:403,accessIssue:{code:'BACKEND_CHALLENGE'}}});expect(f.run).toHaveBeenCalledOnce();
 });
 it('keeps connection project scope and denies cross-origin navigation',async()=>{
  const f=await fixture();await f.execute({action:'backend.put',projectId:'demo',profile,cookie:'session=private-cookie'});
  for(const target of ['//evil.test/data','/\\evil.test','/data\nheader=x'])expect(()=>backendUrl(profile.origin,target)).toThrow('BACKEND_PATH_DENIED');
  expect((await f.execute({action:'backend.request',projectId:'other',connectionId:'admin',path:'/',method:'GET'})).code).toBe('UNKNOWN_PROJECT');
  expect((await f.execute({action:'backend.request',projectId:'demo',connectionId:'admin',path:'//evil.test',method:'GET'})).code).toBe('BACKEND_PATH_DENIED');expect(f.run).not.toHaveBeenCalled();
  await f.execute({action:'backend.remember',projectId:'demo',connectionId:'admin',path:'/services',description:'Service IDs'});expect(f.manager.describe('demo')[0]?.navigation).toEqual([{path:'/services',description:'Service IDs'}]);
 });
 it('reports expired credentials and deletes access without exposing content',async()=>{
  const f=await fixture();await f.execute({action:'backend.put',projectId:'demo',profile,cookie:'session=private-cookie'});const profiles=f.rows.get('backends:demo');profiles[0].expiresAt='2000-01-01T00:00:00.000Z';expect(f.manager.describe('demo')[0]?.expired).toBe(true);
  expect((await f.execute({action:'backend.delete',projectId:'demo',connectionId:'admin'})).ok).toBe(true);expect(f.manager.describe('demo')).toEqual([]);
 });
 it('rejects environment files tracked in Git and never journals environment content',async()=>{
  const f=await fixture();f.run.mockImplementation(async(_exe,args)=>args[0]==='ls-files'?'.env':'');
  expect((await f.execute({action:'environment.put',projectId:'demo',content:'SECRET=private-value',replace:false})).code).toBe('ENV_TRACKED_BY_GIT');
  f.run.mockImplementation(async(_exe,args)=>args[0]==='check-ignore'?'.env':'');expect((await f.execute({action:'environment.put',projectId:'demo',content:'SECRET=private-value',replace:false})).ok).toBe(true);expect(await readFile(path.join(f.project,'.env'),'utf8')).toBe('SECRET=private-value');expect(JSON.stringify([...f.rows])).not.toContain('private-value');
  expect((await f.execute({action:'environment.put',projectId:'demo',content:'SECRET=new',replace:false})).code).toBe('ENV_EXISTS');
 });
 it('plans CloudPanel without creating a site, then creates once and reports certificate failure separately',async()=>{
  const f=await fixture(),calls:Array<{exe:string;args:string[]}>=[];const manager=new WorkspaceManager(f.registry,f.ledger,f.vault,f.root,{cloudpanel:true,platform:'linux',homeRoot:f.dir,run:async(exe,args)=>{calls.push({exe,args});if(args[0]==='site:add:nodejs')await mkdir(path.join(f.dir,'siteuser','htdocs','test.example.com'),{recursive:true});if(args[0]==='lets-encrypt:install:certificate')throw new Error('PROCESS_FAILED');return '';}});
  const execute=(operation:WorkspaceAction)=>manager.execute({id:randomUUID(),actorId:'123',expiresAt:Date.now()+300000,operation});
  const plan=await execute({action:'site.plan',site:{domain:'test.example.com',siteUser:'siteuser',runtime:'node'}});expect(plan.ok).toBe(true);expect(calls.map(c=>c.args[0])).toEqual(['--version']);expect((plan.data as any).operation.site.port).toBeGreaterThanOrEqual(4100);
  const applied=await execute({action:'site.apply',reviewId:(plan.data as any).reviewId});expect(applied).toMatchObject({ok:true,data:{siteCreated:true,httpsReady:false,runtimeReady:false}});expect(JSON.stringify(applied)).not.toContain('siteUserPassword');expect(calls.filter(c=>c.args[0]==='site:add:nodejs')).toHaveLength(1);
  expect((await execute({action:'site.apply',reviewId:(plan.data as any).reviewId})).code).toBe('REVIEW_EXPIRED');
  const registered=await execute({action:'project.plan',project:{id:'site-project',name:'Site project',source:'folder',location:(applied.data as any).documentRoot}});expect(registered.ok).toBe(true);
 });
 it('does not run CloudPanel when disabled',async()=>{const f=await fixture();expect((await f.execute({action:'site.plan',site:{domain:'demo.example.com',siteUser:'demo',runtime:'node',port:5000,version:'22'}})).code).toBe('CLOUDPANEL_UNAVAILABLE');expect(f.run).not.toHaveBeenCalled();});
 it('constrains model tools to active-project read access and excludes secret ingestion',()=>{
  expect(parseWorkspaceTool({action:'backend.list'},'demo')).toEqual({action:'backend.list',projectId:'demo'});
  expect(()=>parseWorkspaceTool({action:'backend.list',projectId:'other'},'demo')).not.toThrow();expect(parseWorkspaceTool({action:'backend.list',projectId:'other'},'demo')).toMatchObject({projectId:'demo'});
  expect(()=>parseWorkspaceTool({action:'backend.put',cookie:'secret'},'demo')).toThrow('TOOL_ACTION_DENIED');
 });
 it('runs real subprocesses with bounded output and no shell evaluation',async()=>{expect(await runCommand(process.execPath,['-e','process.stdout.write(process.argv[1])','$(echo unsafe)'])).toBe('$(echo unsafe)');await expect(runCommand(process.execPath,['-e','process.stdout.write("a".repeat(100))'],{limit:10})).rejects.toThrow('RESPONSE_TOO_LARGE');});
});
describe('multi-Agent credentials and workspace broker',()=>{
 it('starts an async provisioning operation once, exposes progress and preserves the final result',async()=>{
  const send=vi.fn(()=>true),service=new WorkspaceService('123',()=>true,send),id=randomUUID(),reviewId=randomUUID();
  const [a,b]=await Promise.all([service.begin('vps',{action:'project.apply',reviewId},id),service.begin('vps',{action:'project.apply',reviewId},id)]);
  expect(a.id).toBe(b.id);await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());
  await service.progress('rdp',id,'cloning');expect((await service.operation(id))?.stage).toBe('dispatching');
  await service.progress('vps',id,'cloning');expect(await service.operation(id)).toMatchObject({status:'running',stage:'cloning'});
  await service.result('vps',{id,ok:true,code:'OK',data:{projectId:'new',codeReady:true,runtimeReady:false}});
  await vi.waitFor(async()=>expect(await service.operation(id)).toMatchObject({status:'completed',result:{data:{projectId:'new'}}}));
  expect((await service.begin('vps',{action:'project.apply',reviewId},id)).status).toBe('completed');expect(send).toHaveBeenCalledOnce();
  await expect(service.begin('rdp',{action:'project.apply',reviewId},id)).rejects.toThrow('OPERATION_ID_CONFLICT');service.close();
 });
 it('publishes real clone/register stages and scopes managed process tools to the active project',async()=>{
  const f=await fixture(),plan=await f.execute({action:'project.plan',project:{id:'second',name:'Second',source:'github',location:'git@github.com:example/repo.git'}}),stages:string[]=[];
  await f.manager.execute({id:randomUUID(),actorId:'123',expiresAt:Date.now()+300000,operation:{action:'project.apply',reviewId:(plan.data as any).reviewId}},stage=>stages.push(stage));
  expect(stages).toEqual(['preparing','cloning','registering']);
  expect(parseWorkspaceTool({action:'process.stop',projectId:'other',name:'dev'},'demo')).toEqual({action:'process.stop',projectId:'demo',name:'dev'});
 });

 it('requires different credentials for every Agent',()=>{
  expect(controllerConfigSchema.safeParse({AGENT_ID:'rdp',AGENT_TOKEN:'a'.repeat(40),AGENT_CREDENTIALS:JSON.stringify({vps:'a'.repeat(40)})}).success).toBe(false);
  expect(controllerConfigSchema.safeParse({AGENT_ID:'rdp',AGENT_TOKEN:'a'.repeat(40),AGENT_CREDENTIALS:JSON.stringify({vps:'b'.repeat(40)})}).success).toBe(true);
 });
 it('ignores results from another Agent and routes only to the selected one',async()=>{
  const send=vi.fn(()=>true),service=new WorkspaceService('123',()=>true,send);const promise=service.request('vps',{action:'status'});await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());const request=(send.mock.calls[0] as any)[1].payload;
  await service.result('rdp',{id:request.id,ok:true,code:'OK',data:'wrong'});expect((service as any).pending.size).toBe(1);await service.result('vps',{id:request.id,ok:true,code:'OK',data:'right'});expect((await promise).data).toBe('right');service.close();
 });
});
