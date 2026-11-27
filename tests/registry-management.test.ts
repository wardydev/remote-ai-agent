import { mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach,describe,expect,it } from 'vitest';
import { registryChangeSchema,scriptDefinitionSchema,type RegistryChange } from '../packages/protocol/src/index.js';
import { ScriptRegistry } from '../apps/agent/src/script-registry.js';
import { AgentTaskRuntime } from '../apps/agent/src/task-runtime.js';
import { safeIntent,guardClarification,statusQuestion } from '../apps/controller/src/intent-rules.js';
import { TelemetryCache } from '../apps/controller/src/registry-management.js';
const cleanup:Array<()=>void>=[];afterEach(()=>cleanup.splice(0).reverse().forEach(fn=>fn()));
function fixture(){
 const directory=mkdtempSync(path.join(os.tmpdir(),'remote-registry-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const file=path.join(directory,'registry.json'); const executable=realpathSync(process.execPath);
 writeFileSync(path.join(directory,'check-service.mjs'),'console.log("fixture only");');
 writeFileSync(file,JSON.stringify({configRevision:1,allowedExecutables:[executable],projects:[{id:'bot-check',name:'Fixture',path:directory,scripts:[{id:'api',role:'api',executable,args:['api.mjs'],workingDirectory:directory,type:'long-running'}]}]}));
 const registry=new ScriptRegistry(file);
 const change=(overrides:Partial<RegistryChange['definition']>={}):RegistryChange=>registryChangeSchema.parse({id:randomUUID(),actorId:'123',baseRevision:registry.snapshot.configRevision,projectId:'bot-check',definition:{id:'check-service',name:'Check service',aliases:['cek premium'],runtime:'node',entrypoint:'check-service.mjs',dependsOn:['api'],...overrides}});
 return{directory,file,registry,change};
}
describe('dynamic local registry',()=>{
 it('atomically adds a script, keeps existing process fingerprint stable, and restores it after restart',()=>{
  const f=fixture();const previous=f.registry.fingerprint('bot-check','api');const request=f.change();
  expect(f.registry.apply(request,()=>true).code).toBe('APPLIED');
  expect(f.registry.get('bot-check','check-service')?.args).toEqual([realpathSync(path.join(f.directory,'check-service.mjs'))]);
  expect(f.registry.fingerprint('bot-check','api')).toBe(previous);
  expect(f.registry.snapshot.projects[0]?.scripts[1]).toMatchObject({name:'Check service',aliases:['cek premium'],managedByDashboard:true});
  const recovered=new ScriptRegistry(f.file);expect(recovered.snapshot).toEqual(f.registry.snapshot);
  const data=readFileSync(f.file,'utf8');expect(recovered.apply(request,()=>false).code).toBe('APPLIED');expect(readFileSync(f.file,'utf8')).toBe(data);
 });
 it('rejects stale revisions, missing files, external symlinks and core-script replacement without modifying the file',()=>{
  const f=fixture();const before=readFileSync(f.file,'utf8');
  expect(f.registry.apply({...f.change(),baseRevision:'f'.repeat(64)},()=>true).code).toBe('REVISION_CHANGED');
  expect(f.registry.apply(f.change({entrypoint:'missing.mjs'}),()=>true).code).toBe('INVALID_SCRIPT');
  expect(f.registry.apply(f.change({id:'api'}),()=>true).code).toBe('INVALID_SCRIPT');
  const outside=mkdtempSync(path.join(os.tmpdir(),'remote-external-'));cleanup.push(()=>rmSync(outside,{recursive:true,force:true}));
  writeFileSync(path.join(outside,'outside.mjs'),'');symlinkSync(path.join(outside,'outside.mjs'),path.join(f.directory,'linked.mjs'));
  expect(f.registry.apply(f.change({entrypoint:'linked.mjs'}),()=>true).code).toBe('INVALID_SCRIPT');expect(readFileSync(f.file,'utf8')).toBe(before);
 });
 it('requires stopped state for edits and rejects a disabled dependency or dependency cycle',()=>{
  const f=fixture();expect(f.registry.apply(f.change(),()=>true).status).toBe('applied');
  expect(f.registry.apply(f.change({name:'Changed'}),()=>false).code).toBe('PROCESS_NOT_STOPPED');
  expect(f.registry.apply(f.change({dependsOn:['check-service']}),()=>true).code).toBe('DEPENDENCY_CONFLICT');
  expect(f.registry.apply(f.change({id:'other-service',name:'Other service',dependsOn:['check-service']}),()=>true).code).toBe('APPLIED');
  expect(f.registry.apply(f.change({enabled:false}),()=>true).code).toBe('DEPENDENCY_CONFLICT');
 });
 it('disables a stopped script and refuses unsafe paths and arbitrary runtime flags',()=>{
  const f=fixture();expect(f.registry.apply(f.change(),()=>true).status).toBe('applied');
  expect(f.registry.apply(f.change({enabled:false}),()=>true).status).toBe('applied');expect(f.registry.get('bot-check','check-service')).toBeUndefined();
  expect(f.registry.snapshot.projects[0]?.scripts[1]?.enabled).toBe(false);
  for(const entrypoint of ['../other.mjs','C:/outside.mjs','/outside.mjs','node_modules/script.mjs'])expect(scriptDefinitionSchema.safeParse({...f.change().definition,entrypoint}).success).toBe(false);
  expect(scriptDefinitionSchema.safeParse({...f.change().definition,args:['--eval','malicious']}).success).toBe(false);
 });
 it('persists request results in the Agent ledger and refuses changes while a task is unresolved',()=>{
  const f=fixture();const runtime=new AgentTaskRuntime(path.join(f.directory,'data'),f.file,'secret');cleanup.push(()=>runtime.stop());
  const task={id:randomUUID(),actorId:'123',expiresAt:new Date(Date.now()+120000).toISOString(),payload:{action:'status' as const,projectId:'bot-check',scriptId:'api',lines:50,configRevision:runtime.registry.snapshot.configRevision}};
  runtime.ledger.accept(task);const request=f.change();expect(runtime.change(request).code).toBe('BUSY');
  runtime.ledger.emit(task.id,'completed',{code:'STATUS',processStatus:'stopped'});expect(runtime.change(request).code).toBe('BUSY');
  expect(runtime.change(f.change()).code).toBe('APPLIED');
 });
});
describe('dynamic intent and telemetry',()=>{
 const scripts=[{id:'api',role:'api'},{id:'bot-login',role:'bot-login'},{id:'check-service',name:'Check service',aliases:['cek premium'],role:'worker'}];
 it('resolves names, aliases and scoped negation for scripts added at runtime',()=>{
  const proposal={decision:'clarify' as const,action:null,target:null};
  expect(safeIntent('Jalankan cek premium',proposal,scripts)).toEqual({decision:'action',action:'start',target:'check-service'});
  expect(safeIntent('Jalankan check service, jangan jalankan bot login PHP',proposal,scripts)).toEqual({decision:'action',action:'start',target:'check-service'});
  expect(guardClarification('jalankan','check service',proposal,scripts).target).toBe('check-service');
  expect(statusQuestion('cek status cek premium',scripts)?.target).toBe('check-service');
 });
 it('asks for clarification when aliases overlap and excludes disabled scripts',()=>{
  const proposal={decision:'action' as const,action:'start' as const,target:'check-service'};
  expect(safeIntent('jalankan cek premium',proposal,[...scripts,{id:'other',aliases:['cek premium'],role:'worker'}]).decision).toBe('clarify');
  expect(statusQuestion('cek status cek premium',scripts.map(script=>({...script,enabled:script.id!=='check-service'})))?.target).toBeUndefined();
 });
 it('marks stale/offline telemetry and hides observations from older registry revisions',()=>{
  const cache=new TelemetryCache();const revision='a'.repeat(64);
  cache.accept({configRevision:revision,observedAt:new Date().toISOString(),scripts:[{projectId:'bot-check',scriptId:'api',result:{code:'STATUS',processStatus:'running',pid:123}}]});
  expect(cache.snapshot(revision,true)[0]?.stale).toBe(false);expect(cache.snapshot(revision,false)[0]?.stale).toBe(true);expect(cache.snapshot('b'.repeat(64),true)).toEqual([]);
 });
});
