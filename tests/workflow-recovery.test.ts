import { EventEmitter } from 'node:events';import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { describe,expect,it,vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ExecutionLedger } from '../apps/agent/src/ledger.js';
import { sandboxCommandRunner } from '../apps/agent/src/sandbox-command.js';
import type { ScriptTask } from '../packages/protocol/src/index.js';
describe('workflow uncertainty and local recovery',()=>{
 it('closes only the reviewed workflow task without changing the running API process',()=>{
  const ledger=new ExecutionLedger(':memory:');try{
   const task:ScriptTask={id:randomUUID(),actorId:'123',expiresAt:new Date(Date.now()+60000).toISOString(),payload:{action:'service-test',projectId:'demo',scriptId:'api',lines:50,configRevision:'a'.repeat(64),testId:'service-a'}};
   ledger.accept(task);ledger.emit(task.id,'unknown',{code:'WORKFLOW_FAILED',processStatus:'unknown'});
   const workerProcess={key:'demo/api',taskId:'worker',identity:{pid:200,parentPid:1,createdAt:'fixture',executable:process.execPath},children:[],status:'running' as const};ledger.saveProcess(workerProcess);
   ledger.resolveWorkflow(task.id);expect(ledger.get(task.id)?.status).toBe('failed');expect(ledger.process('demo/api')).toEqual(workerProcess);expect(ledger.outbox().at(-1)?.result?.text).toContain('Tidak ada retry');
  }finally{ledger.close();}
 });
 it('preserves an unidentified verification helper as unknown without killing by name',async()=>{
  const ledger=new ExecutionLedger(':memory:');try{
   const child=Object.assign(new EventEmitter(),{pid:800,stdout:new PassThrough(),stderr:new PassThrough()});const stop=vi.fn();const runner=sandboxCommandRunner(ledger,{list:async()=>[],stopTree:stop},vi.fn(()=>child) as unknown as typeof spawn);
   const id=randomUUID();expect(await runner(process.execPath,[],'/tmp',Date.now()+20,id)).toMatchObject({unknown:true});expect(ledger.analysisJob(id)?.identity).toBeNull();expect(stop).not.toHaveBeenCalled();
  }finally{ledger.close();}
 });
 it('stops only a verified helper tree on timeout, then clears its job after absence is verified',async()=>{
  const ledger=new ExecutionLedger(':memory:');try{
   let alive=true;const identity={pid:801,parentPid:1,createdAt:'fixture',executable:process.execPath};const child=Object.assign(new EventEmitter(),{pid:801,stdout:new PassThrough(),stderr:new PassThrough()});
   const stop=vi.fn(async()=>{alive=false;child.emit('close',null);});const runner=sandboxCommandRunner(ledger,{list:async()=>alive?[identity]:[],stopTree:stop},vi.fn(()=>child) as unknown as typeof spawn);
   const id=randomUUID();const result=await runner(process.execPath,[],'/tmp',Date.now()+20,id);expect(result.unknown).not.toBe(true);expect(stop).toHaveBeenCalledWith(identity,[]);expect(ledger.analysisJob(id)).toBeUndefined();
  }finally{ledger.close();}
 });
});
