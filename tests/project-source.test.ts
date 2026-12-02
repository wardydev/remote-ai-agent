import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,realpathSync } from 'node:fs';
import path from 'node:path';import os from 'node:os';
import { projectInventory, selectSource } from '../apps/agent/src/project-source.js';
import { registryChangeSchema } from '../packages/protocol/src/index.js';
import { ScriptRegistry } from '../apps/agent/src/script-registry.js';
const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'project-discovery-')));roots.push(root);return root;}
describe('automatic project evidence and service discovery',()=>{
 it('finds a nested handler without an allowlist and excludes private paths, binary files and symlinks',()=>{
  const root=fixture();mkdirSync(path.join(root,'app/check'),{recursive:true});mkdirSync(path.join(root,'node_modules'));mkdirSync(path.join(root,'uploads'));
  writeFileSync(path.join(root,'app/check/route.js'),'router.get("/check", handler)');writeFileSync(path.join(root,'.env'),'TOKEN=private');writeFileSync(path.join(root,'cookies.json'),'private');writeFileSync(path.join(root,'node_modules','index.js'),'private');writeFileSync(path.join(root,'uploads','data.json'),'private');writeFileSync(path.join(root,'binary.js'),'\0private');
  const outside=fixture();writeFileSync(path.join(outside,'external.js'),'private');symlinkSync(path.join(outside,'external.js'),path.join(root,'linked.js'));
  const files=selectSource(root,projectInventory(root),'cek route app/check');expect(files).toEqual({'app/check/route.js':'router.get("/check", handler)'});
 });
 it('bounds evidence, prioritizes the requested path and excludes credential-bearing files from coding',()=>{
  const root=fixture();for(let i=0;i<25;i++)writeFileSync(path.join(root,`service-${i}.js`),'const n=1;');writeFileSync(path.join(root,'private.js'),"const password = 'SHOULD_NOT_SEND';");
  const files=selectSource(root,projectInventory(root),'service-24.js',[],[],true);expect(Object.keys(files)[0]).toBe('service-24.js');expect(Object.keys(files)).toHaveLength(20);expect(files).not.toHaveProperty('private.js');
 });
 it('budgets the serialized source including escaped content to avoid SOURCE_LIMIT',()=>{
  const root=fixture();for(let i=0;i<8;i++)writeFileSync(path.join(root,`escape-${i}.js`),'"\\'.repeat(20000));
  const source=selectSource(root,projectInventory(root),'escape');expect(Object.keys(source).length).toBeGreaterThan(0);expect(Buffer.byteLength(JSON.stringify(source))).toBeLessThanOrEqual(131072);
 });
 it('discovers loopback health and literal mounted Express routes without executing source or guessing parameterized routes',()=>{
  const root=fixture();mkdirSync(path.join(root,'app/check'),{recursive:true});
  writeFileSync(path.join(root,'app.js'),`const checkRoutes=require('./app/check/route'); app.use('/api',checkRoutes); app.get('/health',health);`);
  writeFileSync(path.join(root,'app/check/route.js'),`router.get('/service-a',handler); router.post('/check',handler); router.get('/check/:id',handler); router.get(process.env.PATH,handler);`);
  const registry=new ScriptRegistry('unused',{configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'demo',name:'Demo',path:root,analysis:{enabled:true},scripts:[{id:'api',executable:process.execPath,args:['app.js'],workingDirectory:root,type:'long-running',health:{url:'http://127.0.0.1:4567/health',port:4567}}]}]});
  const project=registry.snapshot.projects[0]!;expect(project.codingEnabled).toBe(true);expect(project.serviceTests?.map(test=>test.url)).toEqual(['http://127.0.0.1:4567/health','http://127.0.0.1:4567/api/service-a','http://127.0.0.1:4567/api/check']);expect(project.serviceTests?.[2]?.method).toBe('POST');expect(project.serviceTests?.every(test=>test.effect.includes('belum dipastikan'))).toBe(true);
 });
 it('keeps inferred endpoints out of persisted operator config and refreshes them from source after a script registration',()=>{
  const root=fixture();const file=path.join(root,'registry.json');writeFileSync(path.join(root,'app.js'),"app.get('/old',handler)");
  writeFileSync(file,JSON.stringify({configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'demo',name:'Demo',path:root,analysis:{enabled:true},scripts:[{id:'api',executable:process.execPath,args:['app.js'],workingDirectory:root,type:'long-running',health:{url:'http://127.0.0.1:4567/health',port:4567}}]}]}));
  const registry=new ScriptRegistry(file);const change=registryChangeSchema.parse({id:'a86f2af4-dd5c-4234-b5e4-1e67bb1f04a1',actorId:'123',projectId:'demo',baseRevision:registry.snapshot.configRevision,definition:{id:'worker',name:'Worker',aliases:[],runtime:'node',entrypoint:'app.js',dependsOn:[]}});
  expect(registry.apply(change,()=>true).code).toBe('APPLIED');expect(JSON.parse(readFileSync(file,'utf8')).projects[0].serviceTests).toEqual([]);
  writeFileSync(path.join(root,'app.js'),"app.get('/new',handler)");
  expect(registry.apply({...change,id:'ea66ca67-4c08-451f-97cc-591f7d9294bc',baseRevision:registry.snapshot.configRevision,definition:{...change.definition,name:'Worker updated'}},()=>true).code).toBe('APPLIED');
  const refreshed=new ScriptRegistry(file);expect(refreshed.snapshot.projects[0]?.serviceTests?.some(test=>test.url.endsWith('/old'))).toBe(false);expect(refreshed.snapshot.projects[0]?.serviceTests?.some(test=>test.url.endsWith('/new'))).toBe(true);
 });

});
