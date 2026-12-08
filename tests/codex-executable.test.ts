import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,symlink,chmod,realpath,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {canonicalCodexExecutable} from '../apps/agent/src/codex-executable.js';
import {linuxExecutablePaths} from '../apps/agent/src/processes.js';
import {codexAuthProcesses} from '../apps/agent/src/codex-auth-recovery.js';
import {MiniFailureDiagnostics,miniFailureCode} from '../apps/controller/src/mini-diagnostics.js';
const cleanup:string[]=[];afterEach(async()=>{for(const dir of cleanup.splice(0))await rm(dir,{recursive:true,force:true});});
async function fixture(){const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'codex-npm-')));cleanup.push(dir);const root=path.join(dir,'lib/node_modules/@openai/codex');await mkdir(path.join(root,'bin'),{recursive:true});await writeFile(path.join(root,'package.json'),JSON.stringify({name:'@openai/codex'}));const script=path.join(root,'bin/codex.js');await writeFile(script,'#!/usr/bin/env node\nthrow new Error("never execute launcher");\n');await mkdir(path.join(dir,'bin'));const link=path.join(dir,'bin/codex');await symlink(script,link);return{dir,root,link};}
async function native(file:string){await mkdir(path.dirname(file),{recursive:true});await writeFile(file,Buffer.from('7f454c4600000000','hex'));await chmod(file,0o700);return file;}
describe('Codex executable identity on POSIX',()=>{
 it('resolves an nvm npm symlink through its platform dependency without executing the launcher',async()=>{
  const f=await fixture(),platform=path.join(f.root,'node_modules/@openai/codex-linux-x64');await mkdir(platform,{recursive:true});await writeFile(path.join(platform,'package.json'),JSON.stringify({name:'@openai/codex-linux-x64'}));
  const binary=await native(path.join(platform,'vendor/x86_64-unknown-linux-musl/bin/codex'));
  expect(canonicalCodexExecutable(f.link,'linux','x64')).toBe(binary);
 });
 it('supports bundled native packages and refuses an absent binary or unrelated script',async()=>{
  const f=await fixture();expect(()=>canonicalCodexExecutable(f.link,'linux','x64')).toThrow('CODEX_NATIVE_EXECUTABLE_REQUIRED');
  const binary=await native(path.join(f.root,'vendor/x86_64-unknown-linux-musl/codex/codex'));expect(canonicalCodexExecutable(f.link,'linux','x64')).toBe(binary);
  await writeFile(path.join(f.dir,'custom.sh'),'#!/bin/sh\necho untrusted');expect(()=>canonicalCodexExecutable(path.join(f.dir,'custom.sh'),'linux','x64')).toThrow();
 });
 it('canonicalizes standalone native symlinks',async()=>{const f=await fixture(),binary=await native(path.join(f.dir,'native/codex')),link=path.join(f.dir,'native-link');await symlink(binary,link);expect(canonicalCodexExecutable(link,'linux','x64')).toBe(binary);});
 it('uses proc executable paths instead of Linux ps basenames, preserving uncertainty on access denial',async()=>{
  const rows=[{pid:1,parentPid:0,createdAt:'one',executable:'codex'},{pid:2,parentPid:1,createdAt:'two',executable:'node'},{pid:3,parentPid:0,createdAt:'three',executable:'kernel'}];
  const result=await linuxExecutablePaths(rows,async pid=>{if(pid===1)return '/native/codex';throw Object.assign(new Error('secret diagnostic'),{code:pid===2?'EACCES':'ENOENT'});});
  expect(result).toEqual([{...rows[0],executable:'/native/codex'},rows[1]]);
 });
 it('recognizes a launcher whose argv uses the nvm bin symlink instead of codex.js',async()=>{
  const f=await fixture(),identity={pid:10,parentPid:1,createdAt:'birth',executable:'/usr/bin/node'};
  const rows=await codexAuthProcesses([identity],'linux',async()=>['node',f.link,'app-server']);expect(rows).toEqual([{identity,kind:'npm-launcher'}]);
 });
 it('finds app-server and npm wrapper orphans without exposing argv or treating every Node app as Codex',async()=>{
  const rows=['/native/codex','/usr/bin/node','/usr/bin/node'].map((executable,index)=>({pid:index+1,parentPid:0,createdAt:'birth',executable}));
  const result=await codexAuthProcesses(rows,'linux',async pid=>pid===1?['codex','app-server','--secret=private']:pid===2?['node','/nvm/lib/node_modules/@openai/codex/bin/codex.js','app-server']:['node','/website/app.js']);
  expect(result.map(v=>v.kind)).toEqual(['app-server','npm-launcher']);expect(JSON.stringify(result)).not.toContain('private');
 });
});
describe('bounded Mini App rejection diagnostics',()=>{
 it('backs off failing packets, logs an allowlisted reason and never drops or acknowledges them',()=>{
  let now=0;const report=vi.fn(),diagnostics=new MiniFailureDiagnostics(report,()=>now);
  diagnostics.failure('rdp','session',new Error('WORKSPACE_MISMATCH'));
  for(let i=0;i<100;i++)expect(diagnostics.shouldAttempt('rdp','session')).toBe(false);
  expect(diagnostics.shouldAttempt('vps','other')).toBe(true);expect(report).toHaveBeenCalledOnce();
  now=6000;expect(diagnostics.shouldAttempt('rdp','session')).toBe(true);diagnostics.failure('rdp','session',new Error('WORKSPACE_MISMATCH'));expect(report).toHaveBeenCalledOnce();
  now=31000;diagnostics.failure('rdp','session',new Error('WORKSPACE_MISMATCH'));expect(report.mock.calls.at(-1)?.[0]).toMatchObject({agentId:'rdp',sessionId:'session',code:'WORKSPACE_MISMATCH',suppressed:101});
  diagnostics.success('rdp','session');expect(diagnostics.shouldAttempt('rdp','session')).toBe(true);
 });
 it('never logs raw SQL, cipher or provider error text',()=>{
  expect(miniFailureCode({code:'ER_NO_SUCH_TABLE',message:'select secret'})).toBe('ER_NO_SUCH_TABLE');expect(miniFailureCode(new Error('Unsupported state or unable to authenticate data private-cookie'))).toBe('MINI_DATA_DECRYPT_FAILED');expect(miniFailureCode(new Error('token=secret'))).toBe('MINI_EVENT_PERSISTENCE_FAILED');
 });
});
