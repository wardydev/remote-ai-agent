import { afterEach,describe,expect,it,vi } from 'vitest';
import { mkdtempSync,readFileSync,readdirSync,rmSync,mkdirSync } from 'node:fs';
import path from 'node:path';import os from 'node:os';import { randomUUID } from 'node:crypto';
import { CredentialVault } from '../apps/agent/src/credential-vault.js';
import { testService } from '../apps/agent/src/service-testing.js';
import { ScriptRegistry } from '../apps/agent/src/script-registry.js';
import type { ScriptTask } from '../packages/protocol/src/index.js';
const dirs:string[]=[];afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
async function fixture(){
 const root=mkdtempSync(path.join(os.tmpdir(),'service-test-'));dirs.push(root);const project=path.join(root,'project');mkdirSync(project);
 const vault=new CredentialVault(root);const cookie='session=PRIVATE-COOKIE-abc; auth=ANOTHER-SECRET-123';
 const saved=await vault.handle({id:randomUUID(),actorId:'123',action:'put',projectId:'demo',credentialId:'test-cookie',origin:'http://127.0.0.1:4567',cookie,expiresAt:new Date(Date.now()+600000).toISOString()});const credential=saved.credentials[0]!;
 const registry=new ScriptRegistry('unused',{configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'demo',name:'Demo',path:project,scripts:[{id:'api',executable:process.execPath,args:[],workingDirectory:project,type:'long-running'}],serviceTests:[{id:'service-a',name:'Service A',scriptId:'api',url:'http://127.0.0.1:4567/check-a',effect:'Dapat memperbarui status akun'}]}]});
 const task:ScriptTask={id:randomUUID(),actorId:'123',expiresAt:new Date(Date.now()+60000).toISOString(),payload:{action:'service-test',projectId:'demo',scriptId:'api',lines:50,configRevision:registry.snapshot.configRevision,testId:'service-a',credentialId:credential.id,credentialVersion:credential.version}};
 return{vault,cookie,saved,registry,task};
}
describe('private service test credentials',()=>{
 it('encrypts cookie data at rest and returns only metadata',async()=>{
  const f=await fixture();expect(await f.vault.get('demo','test-cookie',f.saved.credentials[0]!.version,'http://127.0.0.1:4567')).toBe(f.cookie);
  for(const name of readdirSync(f.vault.directory))expect(readFileSync(path.join(f.vault.directory,name)).includes(Buffer.from(f.cookie))).toBe(false);
  expect(JSON.stringify(f.saved)).not.toContain('PRIVATE-COOKIE');
  await expect(f.vault.get('demo','test-cookie',randomUUID(),'http://127.0.0.1:4567')).rejects.toThrow('CREDENTIAL_UNAVAILABLE');
 });
 it('sends the cookie only to the registered target without redirects, and omits arbitrary response text',async()=>{
  const f=await fixture();const request=vi.fn(async()=>new Response(JSON.stringify({success:true,status:'premium',message:f.cookie,error:Buffer.from(f.cookie).toString('base64')}),{status:200}));
  const result=await testService(f.task,f.registry,f.vault,request as typeof fetch);
  expect(result.code).toBe('SERVICE_TEST_COMPLETED');expect(result.text).toContain('premium');expect(result.text).not.toMatch(/PRIVATE-COOKIE|ANOTHER-SECRET/);
  const [url,options]=request.mock.calls[0] as unknown as [string,RequestInit];expect(url).toBe('http://127.0.0.1:4567/check-a');expect(options.redirect).toBe('manual');expect((options.headers as Record<string,string>).Cookie).toBe(f.cookie);
 });
 it('does not send a request when the credential version changed',async()=>{
  const f=await fixture();f.task.payload.credentialVersion=randomUUID();const request=vi.fn();expect((await testService(f.task,f.registry,f.vault,request)).code).toBe('WORKFLOW_FAILED');expect(request).not.toHaveBeenCalled();
 });
 it('marks the outcome unknown after a request failure and never retries',async()=>{
  const f=await fixture();const request=vi.fn(async()=>{throw new Error('socket closed '+f.cookie);});const result=await testService(f.task,f.registry,f.vault,request);
  expect(result.processStatus).toBe('unknown');expect(result.text).not.toContain(f.cookie);expect(request).toHaveBeenCalledOnce();
 });
 it('refuses a cookie for a different origin and avoids delimiter collisions in vault identifiers',async()=>{
  const f=await fixture();await expect(f.vault.get('demo','test-cookie',f.saved.credentials[0]!.version,'https://other.invalid')).rejects.toThrow('CREDENTIAL_UNAVAILABLE');
  const put=async(projectId:string,credentialId:string,cookie:string)=>f.vault.handle({id:randomUUID(),actorId:'123',action:'put',projectId,credentialId,cookie,origin:'http://127.0.0.1:4567',expiresAt:new Date(Date.now()+60000).toISOString()});
  const a=await put('a--b','c','session=first');const b=await put('a','b--c','session=second');
  expect(await f.vault.get('a--b','c',a.credentials[0]!.version,'http://127.0.0.1:4567')).toBe('session=first');expect(await f.vault.get('a','b--c',b.credentials[0]!.version,'http://127.0.0.1:4567')).toBe('session=second');
 });
 it('evaluates a registered domain assertion without echoing arbitrary response fields',async()=>{
  const f=await fixture();const definition=f.registry.project('demo')!.serviceTests[0]!;definition.assertions=[{path:'data.premium',equals:true}];
  const request=vi.fn(async()=>new Response(JSON.stringify({data:{premium:false,cookie:f.cookie}}),{status:200}));const result=await testService(f.task,f.registry,f.vault,request as typeof fetch);
  expect(result.testPassed).toBe(false);expect(result.text).toContain('observasi false');expect(result.text).not.toContain('PRIVATE-COOKIE');
 });

});
