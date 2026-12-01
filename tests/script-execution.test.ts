import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs';
import path from 'node:path';import os from 'node:os';import {randomUUID} from 'node:crypto';
import {approvalSignature,payloadHash,type ScriptTask,type TaskResult} from '../packages/protocol/src/index.js';
import {ScriptRegistry} from '../apps/agent/src/script-registry.js';import {ExecutionLedger} from '../apps/agent/src/ledger.js';
import {ScriptExecution} from '../apps/agent/src/script-execution.js';import type {CodexAnalysis} from '../apps/agent/src/analysis.js';
const cleanups:Array<()=>void>=[];afterEach(()=>cleanups.splice(0).reverse().forEach(fn=>fn()));
function fixture(){
 const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'script-execution-')));const project=path.join(root,'project'),data=path.join(root,'private');mkdirSync(project);mkdirSync(data);const entrypoint='update-canva-login.js';
 writeFileSync(path.join(project,entrypoint),"const id=process.argv[2];console.log('fixture',id);\n");writeFileSync(path.join(project,'.env'),'PRIVATE=DO_NOT_SEND\n');
 const registry=new ScriptRegistry('unused',{configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'demo',name:'Demo',path:project,analysis:{enabled:true},scripts:[{id:'api',role:'api',executable:process.execPath,args:['app.js'],workingDirectory:project,type:'long-running'}]}]});
 const ledger=new ExecutionLedger(':memory:');cleanups.push(()=>{ledger.close();rmSync(root,{recursive:true,force:true});});
 const model=vi.fn(async(_task:ScriptTask,options:{complete:(raw:string)=>Promise<TaskResult>})=>options.complete(JSON.stringify({entrypoint,mode:'single-id',lifecycle:'one-shot',description:'Memproses satu ID',usage:'node update-canva-login.js <id>',effects:'Mungkin mengubah status login/database; dependency API perlu diperiksa.'})));
 const runner=vi.fn(async(_taskId:string,_exe:string,_args:string[],_cwd:string,_deadline:number,_signal:AbortSignal)=>({exitCode:0,status:'completed' as const,output:'Success session=PRIVATE_COOKIE'}));
 const scripts=new ScriptExecution(registry,ledger,{run:model}as unknown as CodexAnalysis,data,'a'.repeat(40),['PRIVATE_COOKIE'],runner);
 const task=(prepare:boolean,ids:string[]=[],proposal?:NonNullable<TaskResult['scriptProposal']>):ScriptTask=>{const task:ScriptTask={id:randomUUID(),actorId:'123',expiresAt:new Date(Date.now()+60000).toISOString(),payload:{action:proposal?'script-run':'script-plan',projectId:'demo',scriptId:'api',lines:50,configRevision:registry.snapshot.configRevision,...(proposal?{scriptProposal:proposal}:{prompt:'Cari '+entrypoint,scriptRequest:{entrypoint,ids,prepare}})}};if(proposal){task.approval={id:randomUUID(),expiresAt:task.expiresAt,signature:'0'.repeat(64)};task.approval.signature=approvalSignature(task,'a'.repeat(40));}return task;};
 const run=async(task:ScriptTask)=>{ledger.accept(task);return scripts.run(task);};
 return{root,project,data,entrypoint,registry,ledger,model,runner,scripts,task,run};
}
describe('Codex explains, Agent executes one-shot scripts',()=>{
 it('explains source without execution or mutation, then prepares and approves a sequential ID batch',async()=>{
  const f=fixture();const info=await f.scripts.plan(f.task(false));expect(info.code).toBe('SCRIPT_INFO');expect(f.runner).not.toHaveBeenCalled();expect(JSON.stringify(f.model.mock.calls)).not.toContain('DO_NOT_SEND');
  const request=f.task(true,['1','2','3']);request.payload.scriptRequest={...request.payload.scriptRequest!,guideId:info.scriptProposal!.id,guideHash:info.scriptProposal!.hash};
  const plan=await f.scripts.plan(request);expect(plan.code).toBe('SCRIPT_PLAN_READY');expect(f.model).toHaveBeenCalledOnce();expect(f.runner).not.toHaveBeenCalled();
  const result=await f.run(f.task(true,[],plan.scriptProposal));expect(result.code).toBe('SCRIPT_RUN_COMPLETED');expect(result.scriptRuns?.map(row=>row.args)).toEqual([['1'],['2'],['3']]);
  for(const [index,call] of f.runner.mock.calls.entries()){expect(call[1]).toBe(process.execPath);expect(call[2]).toEqual([path.join(f.project,f.entrypoint),String(index+1)]);expect(call[3]).toBe(f.project);}
  expect(JSON.stringify(result)).not.toContain('PRIVATE_COOKIE');expect(readFileSync(path.join(f.data,'script-runs',f.ledger.workflow('script:'+plan.scriptProposal!.id).usedBy+'.json'),'utf8')).not.toContain('PRIVATE_COOKIE');
 });
 it('rejects missing or tampered approvals, another actor, stale source, and used plans',async()=>{
  const f=fixture();const plan=await f.scripts.plan(f.task(true,['1915']));const unsigned=f.task(true,[],plan.scriptProposal);delete unsigned.approval;expect((await f.scripts.run(unsigned)).code).toBe('POLICY_DENIED');
  const altered=f.task(true,[],plan.scriptProposal);altered.payload.scriptProposal={...plan.scriptProposal!,ids:['999']};expect((await f.scripts.run(altered)).code).toBe('POLICY_DENIED');
  const other=f.task(true,[],plan.scriptProposal);other.actorId='456';expect((await f.scripts.run(other)).code).toBe('POLICY_DENIED');expect(f.runner).not.toHaveBeenCalled();
  const first=f.task(true,[],plan.scriptProposal);expect((await f.run(first)).code).toBe('SCRIPT_RUN_COMPLETED');expect((await f.scripts.run(f.task(true,[],plan.scriptProposal))).code).toBe('POLICY_DENIED');
  const next=await f.scripts.plan(f.task(true,['1916']));writeFileSync(path.join(f.project,f.entrypoint),'changed');expect((await f.run(f.task(true,[],next.scriptProposal))).code).toBe('SCRIPT_RUN_FAILED');expect(f.runner).toHaveBeenCalledOnce();
 });
 it('stops on a nonzero exit and reports unexecuted IDs instead of retrying',async()=>{
  const f=fixture();const plan=await f.scripts.plan(f.task(true,['1','2','3']));f.runner.mockResolvedValueOnce({exitCode:1,status:'failed' as never,output:'failed'});
  const result=await f.run(f.task(true,[],plan.scriptProposal));expect(result.code).toBe('SCRIPT_RUN_FAILED');expect(result.scriptRuns?.map(row=>row.status)).toEqual(['failed','skipped','skipped']);expect(f.runner).toHaveBeenCalledOnce();
 });
 it('preserves uncertainty and stops the batch when a process outcome cannot be verified',async()=>{
  const f=fixture();const plan=await f.scripts.plan(f.task(true,['1','2']));f.runner.mockResolvedValueOnce({exitCode:null as never,status:'unknown' as never,output:''});
  const result=await f.run(f.task(true,[],plan.scriptProposal));expect(result.processStatus).toBe('unknown');expect(result.scriptRuns?.[1]?.status).toBe('skipped');expect(f.runner).toHaveBeenCalledOnce();
 });
 it('never resumes a crash-persisted run after ledger restart and keeps worker recovery separate',async()=>{
  const f=fixture();const filename=path.join(f.data,'restart.sqlite');let ledger=new ExecutionLedger(filename);
  try{
   const planner=new ScriptExecution(f.registry,ledger,{run:f.model}as unknown as CodexAnalysis,f.data,'a'.repeat(40),[],f.runner);
   const proposal=(await planner.plan(f.task(true,['1915']))).scriptProposal!;const task=f.task(true,[],proposal);
   const record=ledger.workflow('script:'+proposal.id);ledger.accept(task);ledger.workflow('script:'+proposal.id,{...record,usedBy:task.id});ledger.analysisJob(task.id,{identity:null,directory:f.project});ledger.emit(task.id,'running');ledger.close();
   ledger=new ExecutionLedger(filename);expect(ledger.get(task.id)?.status).toBe('unknown');expect(ledger.accept(task)).toBe('duplicate');
   const restarted=new ScriptExecution(f.registry,ledger,{run:f.model}as unknown as CodexAnalysis,f.data,'a'.repeat(40),[],f.runner);
   expect((await restarted.run(f.task(true,[],proposal))).code).toBe('POLICY_DENIED');expect(f.runner).not.toHaveBeenCalled();expect(()=>ledger.resolveStopped('demo/api')).toThrow('USE_WORKFLOW_RECOVERY');
   ledger.resolveWorkflow(task.id);expect(ledger.get(task.id)?.status).toBe('failed');expect(ledger.process('demo/api')).toBeUndefined();
  }finally{ledger.close();}
 });
 it('reports the exact contract field rejection without a misleading worktree error or secret content',async()=>{
  const f=fixture();f.model.mockImplementationOnce(async(_task,options)=>options.complete(JSON.stringify({entrypoint:f.entrypoint,mode:'single-id',lifecycle:'one-shot',description:'PRIVATE'.repeat(100),usage:'node file.js ID',effects:'stdout'})));
  const result=await f.scripts.plan(f.task(false));expect(result.code).toBe('WORKFLOW_FAILED');expect(result.text).toContain('SCRIPT_CONTRACT_INVALID');expect(result.text).toContain('description');expect(result.text).not.toContain('PRIVATE');expect(f.runner).not.toHaveBeenCalled();
 });
 it('keeps a loop/server script read-only instead of launching it as a one-shot job',async()=>{
  const f=fixture();f.model.mockImplementationOnce(async(_task,options)=>options.complete(JSON.stringify({entrypoint:f.entrypoint,mode:'no-args',lifecycle:'long-running',description:'Loop worker',usage:'Dijalankan terus',effects:'Mengulang request API'})));
  const result=await f.scripts.plan(f.task(true));expect(result.code).toBe('SCRIPT_INFO');expect(result.scriptProposal?.ready).toBe(false);expect(f.runner).not.toHaveBeenCalled();
 });
 it('binds argument mode and IDs to the approval and refuses unknown contracts',async()=>{
  const f=fixture();f.model.mockImplementationOnce(async(_task,options)=>options.complete(JSON.stringify({entrypoint:f.entrypoint,mode:'unknown',lifecycle:'unknown',description:'Kontrak belum jelas',usage:'Memerlukan pemeriksaan',effects:'Belum diketahui'})));
  const info=await f.scripts.plan(f.task(true,['1915']));expect(info.code).toBe('SCRIPT_INFO');expect(info.scriptProposal?.ready).toBe(false);expect(f.runner).not.toHaveBeenCalled();
  const plan=await f.scripts.plan(f.task(true,['1915']));const original=f.task(true,[],plan.scriptProposal);expect(payloadHash({...original.payload,scriptProposal:{...plan.scriptProposal!,ids:['2']}})).not.toBe(payloadHash(original.payload));
 });
});
