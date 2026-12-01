import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { approvalSignature,validApproval,type ScriptTask,type TaskResult } from '../packages/protocol/src/index.js';
import { CodeWorkflow } from '../apps/agent/src/code-workflow.js';
import { ExecutionLedger } from '../apps/agent/src/ledger.js';
import { ScriptRegistry } from '../apps/agent/src/script-registry.js';
import type { CodexAnalysis } from '../apps/agent/src/analysis.js';
const cleanups:Array<()=>void>=[];
afterEach(()=>{for(const cleanup of cleanups.splice(0))cleanup();});
function fixture(automatic=false){
 const root=mkdtempSync(path.join(os.tmpdir(),'coding-workflow-'));const project=path.join(root,'project');const data=path.join(root,'private');mkdirSync(project);mkdirSync(data);
 const git=(...args:string[])=>execFileSync('git',['-c','core.hooksPath='+data,'-c','core.fsmonitor=false',...args],{cwd:project,env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:os.devNull},encoding:'utf8',stdio:'pipe'});
 git('init','--quiet');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');
 const old='function add(a,b){return a-b;}\nmodule.exports={add};\n';const edited='function add(a,b){return a+b;}\nmodule.exports={add};\n';
 writeFileSync(path.join(project,'sum.cjs'),old);writeFileSync(path.join(project,'sum.test.cjs'),"const assert=require('node:assert/strict');assert.equal(require('./sum.cjs').add(2,3),5);\n");
 // A tracked private file must never be checked out into the coding worktree.
 writeFileSync(path.join(project,'.env'),'PRODUCTION_SECRET=DO_NOT_COPY\n');git('add','.');git('commit','--quiet','--no-gpg-sign','-m','fixture');
 const registry=new ScriptRegistry('unused',{configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'demo',name:'Demo',path:project,analysis:{enabled:true,...(automatic?{}:{sourceFiles:['sum.cjs','sum.test.cjs']})},...(automatic?{}:{coding:{enabled:true,files:['sum.cjs'],verify:{executable:process.execPath,args:['sum.test.cjs']}}}),scripts:[{id:'worker',executable:process.execPath,args:['sum.cjs'],workingDirectory:project,type:'long-running'}]}]});
 const ledger=new ExecutionLedger(':memory:');cleanups.push(()=>{ledger.close();rmSync(root,{recursive:true,force:true});});
 const model=vi.fn(async(task:ScriptTask,options:{complete:(raw:string)=>Promise<TaskResult>})=>options.complete(JSON.stringify(task.payload.action==='plan'?{diagnosis:'Penjumlahan menggunakan pengurangan',strategy:'Ubah operator dan uji 2+3',files:['sum.cjs']}:{summary:'Operator penjumlahan diperbaiki',files:[{path:'sum.cjs',content:edited}]})));
 const runner=vi.fn(async(_exe:string,args:string[],cwd:string)=>{expect(args).toContain('sandbox');expect(args).toContain('permissions.remote-analysis.network.enabled=false');expect(existsSync(path.join(cwd,'.env'))).toBe(false);expect(readFileSync(path.join(cwd,'sum.cjs'),'utf8')).toBe(edited);return{exitCode:0,output:'PASS 2+3=5'};});
 const workflow=new CodeWorkflow(registry,ledger,{run:model} as unknown as CodexAnalysis,data,'a'.repeat(40),process.execPath,runner);
 const task=(action:ScriptTask['payload']['action'],proposal?:NonNullable<TaskResult['proposal']>,actorId='123'):ScriptTask=>{
  const task:ScriptTask={id:randomUUID(),actorId,expiresAt:new Date(Date.now()+120000).toISOString(),payload:{action,projectId:'demo',scriptId:'worker',configRevision:registry.snapshot.configRevision,lines:50,...(action==='plan'?{prompt:'Perbaiki penjumlahan'}:{}),...(proposal?{proposalId:proposal.id,proposalHash:proposal.hash,approvedPlan:proposal}:{})}};
  if(action!=='plan'){task.approval={id:randomUUID(),expiresAt:task.expiresAt,signature:'0'.repeat(64)};task.approval.signature=approvalSignature(task,'a'.repeat(40));}return task;
 };
 return{workflow,ledger,model,runner,project,data,old,edited,task,git};
}
describe('approved code workflow with real isolated Git worktrees',()=>{
 it('plans without code changes, then edits only the approved file in a separate worktree',async()=>{
  const f=fixture();const plan=await f.workflow.run(f.task('plan'));expect(plan.code).toBe('PLAN_READY');expect(existsSync(path.join(f.data,'code-workspaces'))).toBe(false);expect(readFileSync(path.join(f.project,'sum.cjs'),'utf8')).toBe(f.old);
  const code=await f.workflow.run(f.task('code',plan.proposal));expect(code,JSON.stringify(code)).toMatchObject({code:'CODE_READY'});
  const artifact=f.ledger.workflow('artifact:'+plan.proposal!.id);expect(readFileSync(path.join(artifact.workspace,'sum.cjs'),'utf8')).toBe(f.edited);expect(existsSync(path.join(artifact.workspace,'.env'))).toBe(false);
  expect(readFileSync(path.join(f.project,'sum.cjs'),'utf8')).toBe(f.old);expect(f.git('status','--porcelain')).toBe('');
  const verified=await f.workflow.run(f.task('verify',plan.proposal));expect(verified).toMatchObject({code:'VERIFY_COMPLETED',exitCode:0});expect(f.runner).toHaveBeenCalledOnce();
 });
 it('discovers project source and a syntax check without coding.files, verify or analysis.sourceFiles',async()=>{
  const f=fixture(true);const plan=await f.workflow.run(f.task('plan'));
  expect(plan.code).toBe('PLAN_READY');expect(plan.proposal?.verification).toEqual({executable:process.execPath,args:['--check','sum.cjs']});
  expect(JSON.stringify(f.model.mock.calls[0])).not.toContain('DO_NOT_COPY');
  expect((await f.workflow.run(f.task('code',plan.proposal))).code).toBe('CODE_READY');
  expect((await f.workflow.run(f.task('verify',plan.proposal))).code).toBe('VERIFY_COMPLETED');
  expect(readFileSync(path.join(f.project,'sum.cjs'),'utf8')).toBe(f.old);
 });
 it('refuses missing approval, changed approval payload, stale source, and another actor',async()=>{
  const f=fixture();const plan=await f.workflow.run(f.task('plan'));const unsigned=f.task('code',plan.proposal);delete unsigned.approval;expect(validApproval(unsigned,'a'.repeat(40))).toBe(false);expect((await f.workflow.run(unsigned)).code).toBe('WORKFLOW_FAILED');
  const altered=f.task('code',plan.proposal);altered.payload.approvedPlan={...plan.proposal!,summary:'Different action'};expect((await f.workflow.run(altered)).code).toBe('WORKFLOW_FAILED');
  expect((await f.workflow.run(f.task('code',plan.proposal,'456'))).code).toBe('WORKFLOW_FAILED');
  writeFileSync(path.join(f.project,'sum.cjs'),'function different(){}');expect((await f.workflow.run(f.task('code',plan.proposal))).code).toBe('WORKFLOW_FAILED');expect(existsSync(path.join(f.data,'code-workspaces'))).toBe(false);
 });
 it('consumes the plan once, and refuses verification when the diff has changed',async()=>{
  const f=fixture();const plan=await f.workflow.run(f.task('plan'));expect((await f.workflow.run(f.task('code',plan.proposal))).code).toBe('CODE_READY');expect((await f.workflow.run(f.task('code',plan.proposal))).code).toBe('WORKFLOW_FAILED');
  const artifact=f.ledger.workflow('artifact:'+plan.proposal!.id);writeFileSync(path.join(artifact.workspace,'sum.cjs'),'manual revision');expect((await f.workflow.run(f.task('verify',plan.proposal))).code).toBe('WORKFLOW_FAILED');expect(f.runner).not.toHaveBeenCalled();
 });
 it('requires verification and stopped workers, then applies and rolls back without overwriting manual edits',async()=>{
  const f=fixture();const plan=await f.workflow.run(f.task('plan'));await f.workflow.run(f.task('code',plan.proposal));
  expect((await f.workflow.run(f.task('apply',plan.proposal))).code).toBe('WORKFLOW_FAILED');
  await f.workflow.run(f.task('verify',plan.proposal));f.ledger.saveProcess({key:'demo/worker',taskId:'worker',identity:null,children:[],status:'stopped'});
  const applied=await f.workflow.run(f.task('apply',plan.proposal));expect(applied,JSON.stringify(applied)).toMatchObject({code:'CHANGE_APPLIED'});expect(readFileSync(path.join(f.project,'sum.cjs'),'utf8')).toBe(f.edited);
  writeFileSync(path.join(f.project,'sum.cjs'),'manual edit');expect((await f.workflow.run(f.task('rollback',plan.proposal))).code).toBe('WORKFLOW_FAILED');expect(readFileSync(path.join(f.project,'sum.cjs'),'utf8')).toBe('manual edit');
  writeFileSync(path.join(f.project,'sum.cjs'),f.edited);expect((await f.workflow.run(f.task('rollback',plan.proposal))).code).toBe('CHANGE_ROLLED_BACK');expect(readFileSync(path.join(f.project,'sum.cjs'),'utf8')).toBe(f.old);
 });
 it('rejects a model edit outside the approved file list',async()=>{
  const f=fixture();const plan=await f.workflow.run(f.task('plan'));f.model.mockImplementationOnce(async(_task,options)=>options.complete(JSON.stringify({summary:'attempt',files:[{path:'sum.test.cjs',content:'bypass tests'}]})));
  const result=await f.workflow.run(f.task('code',plan.proposal));expect(result.code).toBe('WORKFLOW_FAILED');expect(readFileSync(path.join(f.project,'sum.test.cjs'),'utf8')).toContain('assert.equal');
 });
 it('requires a fresh discard approval and preserves worktrees with manual/untracked files',async()=>{
  const f=fixture();const plan=await f.workflow.run(f.task('plan'));expect((await f.workflow.run(f.task('code',plan.proposal))).code).toBe('CODE_READY');
  const artifact=f.ledger.workflow('artifact:'+plan.proposal!.id);writeFileSync(path.join(artifact.workspace,'manual-note.txt'),'keep this');
  expect((await f.workflow.run(f.task('discard',plan.proposal))).code).toBe('WORKFLOW_FAILED');expect(existsSync(artifact.workspace)).toBe(true);
  rmSync(path.join(artifact.workspace,'manual-note.txt'));expect((await f.workflow.run(f.task('discard',plan.proposal))).code).toBe('WORKTREE_DISCARDED');expect(existsSync(artifact.workspace)).toBe(false);expect(readFileSync(path.join(f.project,'sum.cjs'),'utf8')).toBe(f.old);
 });

});
