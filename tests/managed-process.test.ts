import {afterEach,describe,expect,it} from 'vitest';
import {mkdtemp,realpath,writeFile,readFile,rm,symlink,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import os from 'node:os';
import {ManagedProcesses} from '../apps/agent/src/managed-process.js';
import {ScriptRegistry} from '../apps/agent/src/script-registry.js';
import {NativeProcessInspector} from '../apps/agent/src/processes.js';
import {rpcError} from '../apps/agent/src/mini-rpc.js';
const cleanups:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const fn of cleanups.splice(0).reverse())await fn();});
async function fixture(){
 const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'managed-app-'))),project=path.join(dir,'project');await mkdir(project);
 cleanups.push(()=>rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'registry.json');await writeFile(file,JSON.stringify({configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'demo',name:'Demo',path:project,scripts:[]}]}));
 const registry=new ScriptRegistry(file),records=new Map<string,any>(),ledger={workflow:(id:string,value?:unknown)=>{if(value!==undefined)records.set(id,structuredClone(value));return structuredClone(records.get(id));}};
 const manager=new ManagedProcesses(registry,ledger,dir);
 cleanups.push(async()=>{for(const row of records.values())if(row?.root&&row.directory){const inspector=new NativeProcessInspector(),list=await inspector.list();if(list.some(p=>p.pid===row.root.pid))await inspector.stopTree(row.root,list.filter(p=>p.parentPid===row.root.pid));}});
 return{dir,project,file,manager,registry,ledger,records};
}
describe('Agent-owned persistent applications',()=>{
 it('keeps a real app across manager replacement, prevents duplicates, tails logs and stops the verified tree',async()=>{
  const f=await fixture();const definition={name:'dev',executable:process.execPath,args:['-e','console.log("app-ready");setInterval(()=>{},1000)']};
  const plan=await f.manager.plan('demo',definition);
  expect(await f.manager.start('demo',plan.reviewId)).toMatchObject({code:'STARTED',status:'running',persistent:true});
  await expect(f.manager.start('demo',plan.reviewId)).rejects.toThrow('PROCESS_REVIEW_EXPIRED');
  await expect.poll(async()=> (await f.manager.logs('demo','dev')).text).toContain('app-ready');
  const replacement=new ManagedProcesses(f.registry,f.ledger,f.dir),current=await replacement.status('demo','dev');expect(current.status).toBe('running');
  const again=await replacement.plan('demo',definition);expect(await replacement.start('demo',again.reviewId)).toMatchObject({code:'ALREADY_RUNNING',pid:current.pid});
  const changed=await replacement.plan('demo',{...definition,args:['-e','setInterval(()=>{},2000)']});await expect(replacement.start('demo',changed.reviewId)).rejects.toThrow('PROCESS_DEFINITION_CHANGED');
  expect(await replacement.stop('demo','dev')).toMatchObject({status:'stopped',code:'STOPPED'});
  expect(await replacement.status('demo','dev')).toMatchObject({status:'stopped'});
  expect(await replacement.stop('demo','dev')).toMatchObject({code:'NOT_RUNNING'});
 },15000);
 it('survives actual launcher process exit and remains controllable from another Agent instance',async()=>{
  const f=await fixture(),saved=path.join(f.dir,'ledger.json');
  const module=fileURLToPath(new URL('../apps/agent/src/managed-process.ts',import.meta.url)),registryModule=fileURLToPath(new URL('../apps/agent/src/script-registry.ts',import.meta.url));
  const script=`import {ManagedProcesses} from ${JSON.stringify(pathToFileURL(module).href)};import {ScriptRegistry} from ${JSON.stringify(pathToFileURL(registryModule).href)};import fs from 'node:fs';
   const records=new Map(),ledger={workflow(key,value){if(value!==undefined){records.set(key,value);fs.writeFileSync(${JSON.stringify(saved)},JSON.stringify([...records]));}return records.get(key);}};
   const manager=new ManagedProcesses(new ScriptRegistry(${JSON.stringify(f.file)}),ledger,${JSON.stringify(f.dir)});
   const plan=await manager.plan('demo',{name:'dev',executable:process.execPath,args:['-e','console.log("survived-agent-exit");setInterval(()=>{},1000)']});
   console.log(JSON.stringify(await manager.start('demo',plan.reviewId)));`;
  try{await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',script],{cwd:process.cwd(),timeout:15000});}
  finally{for(const [key,value] of JSON.parse(await readFile(saved,'utf8').catch(()=>'[]')))f.records.set(key,value);}
  const replacement=new ManagedProcesses(f.registry,f.ledger,f.dir);
  expect(await replacement.status('demo','dev')).toMatchObject({status:'running',application:'running'});
  expect((await replacement.logs('demo','dev')).text).toContain('survived-agent-exit');
  expect(await replacement.stop('demo','dev')).toMatchObject({code:'STOPPED'});
 },20000);
 it('bounds escaped log output by serialized JSON bytes',async()=>{
  const f=await fixture();f.ledger.workflow('managed-process:demo:logs',{projectId:'demo',name:'logs',directory:f.dir,status:'stopped'});
  await writeFile(path.join(f.dir,'output.log'),('"\\\n').repeat(10000));
  const result=await f.manager.logs('demo','logs');expect(result.truncated).toBe(true);expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(10000);
 });
 it('reports app exit without leaving an unmanageable owner or silently restarting the app',async()=>{
  const f=await fixture(),plan=await f.manager.plan('demo',{name:'short',executable:process.execPath,args:['-e','process.exit(7)']});await f.manager.start('demo',plan.reviewId);
  await expect.poll(async()=> (await f.manager.status('demo','short')).application).toBe('exited');expect(await f.manager.status('demo','short')).toMatchObject({status:'exited',exitCode:7});
  const again=await f.manager.plan('demo',{name:'short',executable:process.execPath,args:[]});await expect(f.manager.start('demo',again.reviewId)).rejects.toThrow('PROCESS_EXITED_STOP_BEFORE_RESTART');
  expect(await f.manager.stop('demo','short')).toMatchObject({code:'STOPPED'});
 });
 it('rejects cross-project reviews, unsafe cwd and symlink changes between review and execution',async()=>{
  const f=await fixture(),outside=path.join(f.dir,'outside');await mkdir(outside);
  await expect(f.manager.plan('demo',{name:'dev',executable:process.execPath,args:[],cwd:outside})).rejects.toThrow('PROCESS_PATH_DENIED');
  const plan=await f.manager.plan('demo',{name:'dev',executable:process.execPath,args:[]});await expect(f.manager.start('other',plan.reviewId)).rejects.toThrow('PROCESS_REVIEW_EXPIRED');
  const sub=path.join(f.project,'sub');await mkdir(sub);const symlinkPath=path.join(f.project,'redirect');await symlink(outside,symlinkPath);
  await expect(f.manager.plan('demo',{name:'dev',executable:process.execPath,args:[],cwd:symlinkPath})).rejects.toThrow('PROCESS_PATH_DENIED');
 });
 it('does not kill a reused or missing process identity, or auto-retry an uncertain start',async()=>{
  const f=await fixture();f.ledger.workflow('managed-process:demo:dev',{projectId:'demo',name:'dev',directory:f.dir,status:'running',fingerprint:'old',root:{pid:process.pid,createdAt:'wrong-time',executable:process.execPath}});
  expect(await f.manager.status('demo','dev')).toMatchObject({status:'unknown'});
  await expect(f.manager.stop('demo','dev')).rejects.toThrow('PROCESS_RECOVERY_REQUIRED');
  const plan=await f.manager.plan('demo',{name:'dev',executable:process.execPath,args:[]});await expect(f.manager.start('demo',plan.reviewId)).rejects.toThrow('PROCESS_RECOVERY_REQUIRED');
  // Do not let fixture cleanup treat this deliberately false identity as a real owner.
  f.records.clear();
 });
});
describe('sanitized Codex RPC diagnoses',()=>{
 it('reports the failing method and allowlisted reason without leaking raw errors',()=>{
  const error=rpcError('thread/resume',{code:-32000,message:'Thread private-session-id not found; token=super-secret'});
  expect(error.message).toBe('CODEX_THREAD_NOT_FOUND');expect(error.reason).toBe('THREAD_NOT_FOUND');expect(error.method).toBe('thread/resume');expect(JSON.stringify(error)).not.toContain('super-secret');
  expect(rpcError('turn/start',{message:'sandbox permission denied cookie=private'}).reason).toBe('POLICY_OR_PERMISSION');
 });
});
