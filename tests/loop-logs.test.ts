import {afterEach,describe,it,expect,vi} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,lstatSync,utimesSync,symlinkSync,rmSync} from 'node:fs';
import path from 'node:path';import os from 'node:os';import {randomUUID} from 'node:crypto';
import {FileLoopLogs} from '../apps/controller/src/loop-logs.js';
import {loopFailure,type LoopDiagnosticEvent} from '../apps/controller/src/loop-diagnostics.js';
import {DeepInfraLoopModel} from '../apps/controller/src/loop-model.js';
const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){const root=mkdtempSync(path.join(os.tmpdir(),'loop-log-files-'));roots.push(root);return root;}
function files(root:string){return readdirSync(root).flatMap(day=>readdirSync(path.join(root,day)).map(name=>path.join(root,day,name)));}
describe('private bounded TXT logs',()=>{
 it('uses private permissions and accepts metadata only',()=>{
  const dir=fixture(),id=randomUUID();const log=new FileLoopLogs(dir).start(id,'bot-check');
  log.emit({stage:'TOOL_EXECUTE',event:'SUCCESS',step:1,tool:'files',durationMs:7,arguments:'PRIVATE_ARGS',response:'PRIVATE_RESPONSE',code:'PRIVATE_SECRET'} as LoopDiagnosticEvent);log.close();const file=files(dir)[0]!;const text=readFileSync(file,'utf8');expect(text).toContain('PROJECT=bot-check');expect(text).toContain('DURATIONMS=7');expect(text).not.toContain('PRIVATE_');expect(lstatSync(file).mode&0o777).toBe(0o600);expect(lstatSync(dir).mode&0o777).toBe(0o700);
 });
 it('records configured model names for failover without accepting arbitrary model text',()=>{
  const dir=fixture(),log=new FileLoopLogs(dir,7,[],()=>{},65536,1000,['test/primary','test/backup']).start(randomUUID(),'demo');
  log.emit({stage:'MODEL_FALLBACK',event:'START',fromModel:'test/primary',toModel:'test/backup',code:'REQUEST_TIMEOUT',attempt:2});log.emit({stage:'MODEL_REQUEST',event:'START',model:'PRIVATE_UNCONFIGURED_MODEL'});log.close();const text=readFileSync(files(dir)[0]!,'utf8');expect(text).toContain('FROM_MODEL=test/primary');expect(text).toContain('TO_MODEL=test/backup');expect(text).toContain('MODEL=UNKNOWN');expect(text).not.toContain('PRIVATE_UNCONFIGURED_MODEL');
 });
 it('rotates and bounds a run and prunes only expired owned log files',()=>{
  const dir=fixture(),day=path.join(dir,'2020-01-01');mkdirSync(day);const expired=path.join(day,randomUUID()+'.txt');writeFileSync(expired,'old');utimesSync(expired,new Date(0),new Date(0));const preserved=path.join(day,'operator-notes.txt');writeFileSync(preserved,'keep');
  const log=new FileLoopLogs(dir,7,[],()=>{},400).start(randomUUID(),'demo');for(let i=0;i<100;i++)log.emit({stage:'MODEL_REQUEST',event:'START',step:i});log.close();const all=files(dir);expect(all).not.toContain(expired);expect(all).toContain(preserved);const owned=all.filter(file=>file!==preserved);expect(owned).toHaveLength(3);expect(owned.map(file=>readFileSync(file,'utf8')).join('')).toContain('LOG_LIMIT_REACHED');
 });
 it('caps retained completed files while preserving unrelated files and linked targets',()=>{
  const dir=fixture(),day=path.join(dir,new Date().toISOString().slice(0,10));mkdirSync(day);const old=path.join(day,randomUUID()+'.txt');writeFileSync(old,'old');utimesSync(old,new Date(Date.now()-60000),new Date(Date.now()-60000));const outside=path.join(fixture(),'outside.txt');writeFileSync(outside,'preserve');symlinkSync(outside,path.join(day,randomUUID()+'.txt'));
  const log=new FileLoopLogs(dir,7,[],()=>{},65536,1).start(randomUUID(),'demo');log.emit({stage:'RUN',event:'END'});log.close();expect(files(dir)).not.toContain(old);expect(readFileSync(outside,'utf8')).toBe('preserve');
 });
 it('refuses symlink directories and reports filesystem failure without throwing',()=>{
  const dir=fixture(),outside=fixture(),link=path.join(dir,'link');symlinkSync(outside,link);const warn=vi.fn();const logger=new FileLoopLogs(link,7,[],warn);const log=logger.start(randomUUID(),'demo');expect(()=>{log.emit({stage:'RUN',event:'END'});log.close();}).not.toThrow();expect(readdirSync(outside)).toEqual([]);expect(warn).toHaveBeenCalledOnce();
 });
});
describe('specific sanitized model failures',()=>{
 it.each([[400,'PROVIDER_REQUEST_ERROR'],[401,'PROVIDER_AUTH_ERROR'],[429,'PROVIDER_RATE_LIMIT'],[503,'PROVIDER_SERVER_ERROR']])('preserves HTTP %i instead of reporting LOOP_UNAVAILABLE',async(status,code)=>{
  const events:LoopDiagnosticEvent[]=[];const model=new DeepInfraLoopModel('PRIVATE_KEY','test/model',[],async()=>new Response('PRIVATE_BODY',{status}));let caught:unknown;try{await model.turn([{role:'user',content:'PRIVATE_PROMPT'}],[],new AbortController().signal,event=>events.push(event));}catch(error){caught=error;}
  expect(loopFailure(caught)).toMatchObject({code,httpStatus:status});expect(JSON.stringify(events)).not.toContain('PRIVATE_');expect(events.at(-1)?.stage).toBe('MODEL_REQUEST');
 });
 it('distinguishes JSON, network, timeout and parallel calls without raw messages',async()=>{
  const tool={id:'one',type:'function',function:{name:'PRIVATE_TOOL',arguments:'PRIVATE_ARGS'}};
  const cases:Array<[typeof fetch,string,string]>=[
   [async()=>new Response('PRIVATE_BROKEN_JSON'),'MODEL_JSON_INVALID','MODEL_PARSE'],
   [async()=>{throw new TypeError('PRIVATE_NETWORK',{cause:{code:'ECONNRESET'}});},'NETWORK_ERROR','MODEL_REQUEST'],
   [async()=>{throw new DOMException('PRIVATE_TIMEOUT','TimeoutError');},'REQUEST_TIMEOUT','MODEL_REQUEST'],
   [async()=>new Response(JSON.stringify({choices:[{finish_reason:'tool_calls',message:{tool_calls:[tool,{...tool,id:'two'}]}}]})),'MODEL_PARALLEL_CALLS','MODEL_VALIDATE']
  ];
  for(const [request,code,stage] of cases){const events:LoopDiagnosticEvent[]=[];let caught:unknown;try{await new DeepInfraLoopModel('key','model',[],request).turn([{role:'user',content:'PRIVATE_PROMPT'}],[],new AbortController().signal,event=>events.push(event));}catch(error){caught=error;}expect(loopFailure(caught).code).toBe(code);expect(events.at(-1)?.stage).toBe(stage);expect(JSON.stringify(events)).not.toContain('PRIVATE_');}
  expect(loopFailure(new Error('PRIVATE_INTERNAL_ERROR'))).toEqual({code:'UNEXPECTED_ERROR',errorType:'ERROR'});
 });
});
