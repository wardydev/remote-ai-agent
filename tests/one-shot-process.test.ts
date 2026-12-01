import {EventEmitter} from 'node:events';import {PassThrough} from 'node:stream';import {type spawn} from 'node:child_process';
import {afterEach,describe,expect,it,vi}from'vitest';import {mkdtempSync,writeFileSync,rmSync,realpathSync}from'node:fs';import path from'node:path';import os from'node:os';import{randomUUID}from'node:crypto';
import {ExecutionLedger}from'../apps/agent/src/ledger.js';import{oneShotProcess}from'../apps/agent/src/one-shot-process.js';
const cleanup:Array<()=>void>=[];afterEach(()=>cleanup.splice(0).reverse().forEach(fn=>fn()));
function fixture(){const ledger=new ExecutionLedger(':memory:');cleanup.push(()=>ledger.close());return ledger;}
describe('native one-shot process boundary',()=>{
 it('runs a harmless real Node fixture with literal argv and no inherited Agent secrets',async()=>{
  const ledger=fixture();const dir=realpathSync(mkdtempSync(path.join(os.tmpdir(),'one-shot-node-')));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(path.join(dir,'fixture.cjs'),"console.log(JSON.stringify({args:process.argv.slice(2),secret:process.env.AGENT_TOKEN??null}));");
  vi.stubEnv('AGENT_TOKEN','PRIVATE_AGENT_TOKEN');try{const run=oneShotProcess(ledger,{list:async()=>[],stopTree:vi.fn()});const id=randomUUID();const result=await run(id,process.execPath,[path.join(dir,'fixture.cjs'),'1915'],dir,Date.now()+5000,new AbortController().signal);expect(result.status).toBe('completed');expect(JSON.parse(result.output)).toEqual({args:['1915'],secret:null});expect(ledger.analysisJob(id)).toBeUndefined();}finally{vi.unstubAllEnvs();}
 });
 it('persists unknown identity and never kills a process by name when timing out',async()=>{
  const ledger=fixture();const child=Object.assign(new EventEmitter(),{pid:500,stdout:new PassThrough(),stderr:new PassThrough()});const stop=vi.fn();const launch=vi.fn((_exe:string,_args:string[],_options:unknown)=>child);
  const id=randomUUID();const result=await oneShotProcess(ledger,{list:async()=>[],stopTree:stop},launch as unknown as typeof spawn)(id,process.execPath,['fixture.js'],'/tmp',Date.now()+10,new AbortController().signal);
  expect(result.status).toBe('unknown');expect(stop).not.toHaveBeenCalled();expect(ledger.analysisJob(id)?.identity).toBeNull();expect(launch.mock.calls[0]?.[2]).toMatchObject({shell:false,stdio:['ignore','pipe','pipe']});
 });
 it('cancels only a verified process tree and verifies absence before reporting cancellation',async()=>{
  const ledger=fixture();const child=Object.assign(new EventEmitter(),{pid:501,stdout:new PassThrough(),stderr:new PassThrough()});const identity={pid:501,parentPid:1,createdAt:'fixture',executable:process.execPath};let alive=true;const abort=new AbortController();
  const stop=vi.fn(async()=>{alive=false;child.emit('close',null);});let calls=0;const list=async()=>{if(++calls===1)abort.abort();return alive?[identity]:[];};
  const id=randomUUID();const result=await oneShotProcess(ledger,{list,stopTree:stop},vi.fn(()=>child)as unknown as typeof spawn)(id,process.execPath,[],'/tmp',Date.now()+1000,abort.signal);
  expect(result.status).toBe('cancelled');expect(stop).toHaveBeenCalledWith(identity,[]);expect(ledger.analysisJob(id)).toBeUndefined();
 });
 it('retains captured orphan identities after the root exits instead of claiming success or killing browser children',async()=>{
  const ledger=fixture();const identity={pid:601,parentPid:1,createdAt:'root',executable:process.execPath};const browser={pid:602,parentPid:601,createdAt:'child',executable:'/fixture/browser'};
  const child=Object.assign(new EventEmitter(),{pid:601,exitCode:null,stdout:new PassThrough(),stderr:new PassThrough()});let closed=false;const stop=vi.fn();
  const list=async()=>closed?[browser]:[identity,browser];const launch=vi.fn(()=>{setTimeout(()=>{closed=true;child.emit('close',0);},10);return child;});
  const id=randomUUID();const result=await oneShotProcess(ledger,{list,stopTree:stop},launch as unknown as typeof spawn)(id,process.execPath,[],'/tmp',Date.now()+1000,new AbortController().signal);
  expect(result.status).toBe('unknown');expect(ledger.analysisJob(id)?.children).toEqual([browser]);expect(stop).not.toHaveBeenCalled();
 });

});
