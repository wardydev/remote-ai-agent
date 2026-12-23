import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm,readFile,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {NativeProcessInspector,type ProcessInspector} from '../apps/agent/src/processes.js';
import {CodexAuthCache} from '../apps/agent/src/codex-auth-transfer.js';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {ExecutionLedger} from '../apps/agent/src/ledger.js';
import {MiniRuntime} from '../apps/agent/src/mini-runtime.js';
import {NativeTerminal,terminalEnvironment,terminalShell,type TerminalProcess} from '../apps/agent/src/native-terminal.js';
import type {ScriptRegistry} from '../apps/agent/src/script-registry.js';
import type {MiniCommand,MiniPacket,TerminalFrame,TerminalRequest} from '../packages/protocol/src/index.js';
const cleanup:Array<()=>Promise<unknown>|void>=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
function events(packets:MiniPacket[]){return packets.filter(p=>p.parts===1).map(p=>JSON.parse(Buffer.from(p.body,'base64').toString()));}
const base=()=>({id:randomUUID(),sessionId:randomUUID(),projectId:'demo',actorId:'123',expiresAt:Date.now()+120000});
async function fixture(authReady=()=>true){
 const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'direct-runtime-')));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
 const records=new Map<string,any>(),ledger={workflow:(id:string,value?:unknown)=>{if(value!==undefined)records.set(id,structuredClone(value));return structuredClone(records.get(id));}};
 const registry={project:(id:string)=>id==='demo'?{path:dir}:undefined}as unknown as ScriptRegistry;
 let output:(value:Buffer)=>void=()=>{},exit=()=>{};
 const pty:TerminalProcess={start:vi.fn(async(data,exited)=>{output=data;exit=exited;}),write:vi.fn(),resize:vi.fn(),close:vi.fn(async()=>{})},factory=vi.fn(()=>pty);
 const runtime=new MiniRuntime(registry,ledger,true,authReady,factory);cleanup.push(()=>runtime.close());
 const open:MiniCommand={...base(),action:'open',surface:'terminal'};await runtime.execute(open);
 const frames:TerminalFrame[]=[];runtime.terminalSink=frame=>frames.push(frame);
 const request={connectionId:randomUUID(),sessionId:open.sessionId,projectId:'demo',actorId:'123',expiresAt:Date.now()+30000};
 return{runtime,pty,factory,records,ledger,registry,dir,open,frames,request,output:(text:string)=>output(Buffer.from(text)),exit:()=>exit(),command:(action:MiniCommand['action'])=>({...base(),sessionId:open.sessionId,action}as MiniCommand)};
}
describe('direct terminal session lifecycle',()=>{
 it('opens without any thread or model, deduplicates commands, and never journals terminal content',async()=>{
  const f=await fixture();await f.runtime.execute(f.open);expect(f.factory).toHaveBeenCalledOnce();expect(events(f.runtime.packets())).toContainEqual(expect.objectContaining({kind:'command'}));
  await f.runtime.terminal({...f.request,action:'attach'});f.output('private-screen');await f.runtime.terminal({...f.request,action:'input',sequence:1,data:'private-keystroke'});await vi.waitFor(()=>expect(f.pty.write).toHaveBeenCalledWith('private-keystroke'));
  await f.runtime.terminal({...f.request,action:'resize',cols:120,rows:40});expect(f.pty.resize).toHaveBeenCalledWith(120,40);expect(JSON.stringify([...f.records.values()])).not.toMatch(/private-screen|private-keystroke/);
  expect(f.frames.some(frame=>frame.type==='ack'&&frame.sequence===1)).toBe(true);
  await f.runtime.terminal({...f.request,action:'input',sequence:1,data:'replay'});expect(f.pty.write).not.toHaveBeenCalledWith('replay');
 });
 it('reattaches the same PTY without replaying input and rejects a replaced viewer',async()=>{
  const f=await fixture();await f.runtime.terminal({...f.request,action:'attach'});f.output('retained-screen');f.runtime.disconnectTerminals();
  const next={...f.request,connectionId:randomUUID()};await f.runtime.terminal({...next,action:'attach'});expect(f.factory).toHaveBeenCalledOnce();expect(f.frames.filter(v=>v.type==='output').at(-1)).toMatchObject({data:Buffer.from('retained-screen').toString('base64')});
  await f.runtime.terminal({...f.request,action:'input',sequence:1,data:'wrong-viewer'});expect(f.pty.write).not.toHaveBeenCalled();
  expect(f.frames.at(-1)).toMatchObject({type:'error',code:'TERMINAL_CHANNEL_EXPIRED'});
 });
 it('guards actor/project/expiry and serializes simultaneous attaches',async()=>{
  const f=await fixture();for(const bad of [{actorId:'999'},{projectId:'other'},{expiresAt:Date.now()-1}])await f.runtime.terminal({...f.request,...bad,action:'attach'});expect(f.frames.every(v=>v.type==='error')).toBe(true);
  await Promise.all([f.runtime.terminal({...f.request,action:'attach'}),f.runtime.terminal({...f.request,connectionId:randomUUID(),action:'attach'})]);expect(f.factory).toHaveBeenCalledOnce();
 });
 it('blocks account switching until terminal close is confirmed, then allows it',async()=>{
  const f=await fixture();await expect(f.runtime.parkForAuth()).rejects.toThrow('AUTH_TERMINAL_OPEN');await f.runtime.execute(f.command('terminal.close'));await expect(f.runtime.parkForAuth()).resolves.toBeUndefined();expect(f.pty.close).toHaveBeenCalledOnce();
  await f.runtime.execute(f.command('open'));expect(f.factory).toHaveBeenCalledTimes(2);
 });
 it('keeps failed process closure as an auth blocker and does not claim archive succeeded',async()=>{
  const f=await fixture();vi.mocked(f.pty.close).mockRejectedValue(new Error('stop failed'));await f.runtime.execute(f.command('archive'));await expect(f.runtime.parkForAuth()).rejects.toThrow('AUTH_SESSION_UNCERTAIN');expect(f.records.get('mini:'+f.open.sessionId).status).not.toBe('archived');
  expect(events(f.runtime.packets()).some(v=>v.kind==='error'&&v.data.code==='SESSION_RECOVERY_REQUIRED')).toBe(true);vi.mocked(f.pty.close).mockResolvedValue();
 });
 it('returns the exact workspace blocker and allows another session after verified closure',async()=>{
  const f=await fixture(),other:MiniCommand={...base(),action:'open'};await f.runtime.execute(other);expect(events(f.runtime.packets()).find(v=>v.kind==='error')?.data.blockers).toEqual([{sessionId:f.open.sessionId,projectId:'demo',status:'terminal_open'}]);
  await f.runtime.execute(f.command('close'));await f.runtime.execute({...other,id:randomUUID()});expect(f.factory).toHaveBeenCalledTimes(2);
 });
 it('retains legacy thread/history through quarantine, restart, archive and explicit reopen',async()=>{
  const f=await fixture(),id=f.open.sessionId;await f.runtime.close();const persisted=f.ledger.workflow('mini:'+id);persisted.threadId='old-thread';persisted.outbox.push({sessionId:id,sequence:++persisted.sequence,eventId:randomUUID(),part:0,parts:1,body:Buffer.from(JSON.stringify({kind:'user',data:{text:'old-history'}})).toString('base64')});f.ledger.workflow('mini:'+id,persisted);
  const next=new MiniRuntime(f.registry,f.ledger,true,()=>true,f.factory);cleanup.push(()=>next.close());const before=next.packets();expect(next.rejectDelivery({sessionId:id,sequence:before[0]!.sequence,code:'UNKNOWN_SESSION'})).toBe(true);expect(next.packets()).toHaveLength(0);expect(f.ledger.workflow('mini:'+id).threadId).toBe('old-thread');
  await next.execute({...f.open,id:randomUUID(),actorId:'999'});expect(next.packets()).toHaveLength(0);await next.execute({...f.open,id:randomUUID()});expect(next.packets().length).toBeGreaterThan(0);expect(f.ledger.workflow('mini:'+id).threadId).toBe('old-thread');
  await next.execute(f.command('archive'));expect(f.ledger.workflow('mini:'+id).status).toBe('archived');expect(f.ledger.workflow('mini:'+id).threadId).toBe('old-thread');
 });
 it('reopens the on-disk Agent journal after restart without replaying an old open or terminal input',async()=>{
  const f=await fixture();await f.runtime.close();const file=path.join(f.dir,'agent.sqlite');let ledger=new ExecutionLedger(file);ledger.workflow('mini:index',[f.open.sessionId]);ledger.workflow('mini:'+f.open.sessionId,f.ledger.workflow('mini:'+f.open.sessionId));ledger.close();
  ledger=new ExecutionLedger(file);cleanup.push(()=>ledger.close());const factory=vi.fn(()=>f.pty),runtime=new MiniRuntime(f.registry,ledger,true,()=>true,factory);cleanup.push(()=>runtime.close());
  await runtime.execute(f.open);expect(factory).not.toHaveBeenCalled();await runtime.execute({...f.open,id:randomUUID()});expect(factory).toHaveBeenCalledOnce();expect(f.pty.write).not.toHaveBeenCalled();
 });
 it('permanently purges only the local Mini App journal after verified close and retains its ACK receipt across restart',async()=>{
  const f=await fixture();await f.runtime.close();const file=path.join(f.dir,'delete.sqlite');let ledger=new ExecutionLedger(file);const row=f.ledger.workflow('mini:'+f.open.sessionId);row.threadId='legacy-private-thread';row.outbox.push({...row.outbox[0],body:Buffer.from('private-old-chat').toString('base64')});ledger.workflow('mini:index',[f.open.sessionId]);ledger.workflow('mini:'+f.open.sessionId,row);
  await writeFile(path.join(f.dir,'source.txt'),'keep-source');await writeFile(path.join(f.dir,'auth.json'),'keep-credentials');const runtime=new MiniRuntime(f.registry,ledger,true,()=>true,f.factory);
  const command={...f.open,id:randomUUID(),action:'delete' as const,confirmed:true as const};await runtime.execute(command);
  expect(ledger.workflow('mini:'+f.open.sessionId)).toBeUndefined();expect(ledger.workflow('mini:index')).toEqual([]);expect(JSON.stringify(ledger.workflow('mini:deleted'))).not.toMatch(/legacy-private-thread|private-old-chat/);
  const receipt=runtime.packets()[0]!;expect(events([receipt])[0].data).toMatchObject({id:command.id,action:'delete'});await runtime.close();ledger.close();
  ledger=new ExecutionLedger(file);cleanup.push(()=>ledger.close());const restarted=new MiniRuntime(f.registry,ledger,true,()=>true,f.factory);cleanup.push(()=>restarted.close());expect(restarted.packets()).toEqual([receipt]);restarted.ack(receipt.sessionId,receipt.sequence);expect(restarted.packets()).toEqual([]);
  const calls=f.factory.mock.calls.length;await restarted.execute({...f.open,id:randomUUID()});expect(f.factory.mock.calls).toHaveLength(calls);expect(await readFile(path.join(f.dir,'source.txt'),'utf8')).toBe('keep-source');expect(await readFile(path.join(f.dir,'auth.json'),'utf8')).toBe('keep-credentials');
 });
 it('never purges history when closing a terminal fails or when another actor requests deletion',async()=>{
  const f=await fixture(),command={...f.open,id:randomUUID(),action:'delete' as const,confirmed:true as const};await f.runtime.execute({...command,actorId:'999'});expect(f.pty.close).not.toHaveBeenCalled();
  vi.mocked(f.pty.close).mockRejectedValueOnce(new Error('cannot stop'));await f.runtime.execute(command);expect(f.ledger.workflow('mini:'+f.open.sessionId)).toBeDefined();expect(f.ledger.workflow('mini:deleted')).toBeUndefined();expect(events(f.runtime.packets()).some(e=>e.kind==='error'&&e.data.commandId===command.id)).toBe(true);
 });
 it('rejects retired Chat actions and never invokes the PTY for them',async()=>{
  const f=await fixture();await f.runtime.execute({...base(),sessionId:f.open.sessionId,action:'turn',mode:'code',text:'do anything'});expect(events(f.runtime.packets()).at(-1)?.data.code).toBe('AI_CHAT_REMOVED');expect(f.pty.write).not.toHaveBeenCalled();
 });
 it('blocks opening during an account mutation without needing a model or paid account',async()=>{
  const f=await fixture(()=>false);expect(f.factory).not.toHaveBeenCalled();expect(events(f.runtime.packets()).at(-1)?.data.code).toBe('CODEX_AUTH_BUSY_OR_UNVERIFIED');
 });
});
describe('native PTY environment and real execution',()=>{
 it('loads user shell profiles and preserves toolchain/proxy settings while withholding Agent service credentials',()=>{
  const env=terminalEnvironment({HOME:'/user',CODEX_HOME:'/codex',PATH:'/bin',HTTPS_PROXY:'http://proxy',CUSTOM_TEST:'value',TERM:'dumb',AGENT_TOKEN:'secret',TELEGRAM_BOT_TOKEN:'secret',MYSQL_PASSWORD:'secret',DASHBOARD_PASSWORD:'secret'});
  expect(env).toMatchObject({CODEX_HOME:'/codex',HTTPS_PROXY:'http://proxy',CUSTOM_TEST:'value',TERM:'xterm-256color'});expect(JSON.stringify(env)).not.toContain('secret');
  expect(terminalShell('win32',{SystemRoot:'C:\\Windows'})).toEqual({executable:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',args:['-NoLogo']});expect(terminalShell('linux',{SHELL:'/bin/bash'}).args).toEqual(['-l']);expect(()=>terminalShell('linux',{REMOTE_TERMINAL_SHELL:'relative'})).toThrow();
 });
 it('executes Node scripts, edits files and reaches HTTP through the actual local PTY',async()=>{
  const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'native-pty-test-')));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((_req,res)=>res.end('network-ok'));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cleanup.push(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const port=(server.address()as any).port;await writeFile(path.join(dir,'check.cjs'),`require('node:fs').writeFileSync('result.txt','edited');fetch('http://127.0.0.1:${port}').then(r=>r.text()).then(t=>{console.log('SCRIPT_'+t.toUpperCase());process.exit(0)})`);
  const pty=new NativeTerminal(dir);cleanup.push(()=>pty.close());let output='',ended=false;await pty.start(bytes=>{output+=bytes.toString();},()=>{ended=true;},()=>{});pty.resize(110,35);
  pty.write((process.platform==='win32'?`& '${process.execPath.replace(/'/g,"''")}' check.cjs`:`'${process.execPath.replace(/'/g,"'\\''")}' check.cjs`)+'\r');
  await vi.waitFor(()=>expect(output).toContain('SCRIPT_NETWORK-OK'),{timeout:10000});expect(await readFile(path.join(dir,'result.txt'),'utf8')).toBe('edited');await writeFile(path.join(dir,'worker.cjs'),"require('node:fs').writeFileSync('worker.pid',String(process.pid));console.log('WORKER_'+'READY');setInterval(()=>{},1000)");
  pty.write((process.platform==='win32'?`& '${process.execPath.replace(/'/g,"''")}' worker.cjs`:`'${process.execPath.replace(/'/g,"'\\''")}' worker.cjs`)+'\r');await vi.waitFor(()=>expect(output).toContain('WORKER_READY'),{timeout:10000});const workerPid=Number(await readFile(path.join(dir,'worker.pid'),'utf8'));
  await pty.close();await vi.waitFor(()=>expect(ended).toBe(true));expect(()=>process.kill(workerPid,0)).toThrow();
 },20000);
 it('refuses cleanup when an owned PID has changed executable identity',async()=>{
  const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'native-identity-')));cleanup.push(()=>rm(dir,{recursive:true,force:true}));const inspector=new NativeProcessInspector();let alter=false,rootPid=0;
  const stop=vi.fn(inspector.stopTree.bind(inspector)),proxy:ProcessInspector={list:async()=>(await inspector.list()).map(value=>alter&&value.pid===rootPid?{...value,executable:'/unverified/executable'}:value),stopTree:stop};
  const terminal=new NativeTerminal(dir,proxy);cleanup.push(()=>terminal.close());await terminal.start(()=>{},()=>{},value=>{rootPid=value.pid;});alter=true;
  await expect(terminal.close()).rejects.toThrow('PROCESS_CLEANUP_UNVERIFIED');expect(stop).not.toHaveBeenCalled();alter=false;await terminal.close();
 },20000);
 it.skipIf(spawnSync('php',['-v'],{stdio:'ignore'}).status!==0)('runs a real PHP script and syntax check through the PTY',async()=>{
  const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'native-php-')));cleanup.push(()=>rm(dir,{recursive:true,force:true}));await writeFile(path.join(dir,'check.php'),"<?php file_put_contents(__DIR__.'/php-result.txt','tested'); echo 'PHP_'.'READY';");
  const pty=new NativeTerminal(dir);cleanup.push(()=>pty.close());let output='';await pty.start(bytes=>{output+=bytes.toString();},()=>{},()=>{});pty.write('php -l check.php\r');await vi.waitFor(()=>expect(output).toContain('No syntax errors'),{timeout:10000});pty.write('php check.php\r');await vi.waitFor(()=>expect(output).toContain('PHP_READY'),{timeout:10000});expect(await readFile(path.join(dir,'php-result.txt'),'utf8')).toBe('tested');
 },20000);
 it('reads the same credential home after account replacement and a fresh terminal start',async()=>{
  const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'native-account-')));cleanup.push(()=>rm(dir,{recursive:true,force:true}));const store=new CodexAuthCache(path.join(dir,'codex-home'));
  const cache=(account_id:string)=>({auth_mode:'chatgpt',tokens:{id_token:'fixture-id',access_token:'fixture-access',refresh_token:'fixture-refresh',account_id}});await store.replace(cache('old'));
  await writeFile(path.join(dir,'account.cjs'),"console.log('ACCOUNT_'+JSON.parse(require('node:fs').readFileSync(require('node:path').join(process.env.CODEX_HOME,'auth.json'))).tokens.account_id)");
  for(const id of ['old','new']){if(id==='new')await store.replace(cache(id));const pty=new NativeTerminal(dir,undefined,{...process.env,CODEX_HOME:store.home});cleanup.push(()=>pty.close());let output='';await pty.start(bytes=>{output+=bytes.toString();},()=>{},()=>{});
   pty.write((process.platform==='win32'?`& '${process.execPath.replace(/'/g,"''")}' account.cjs`:`'${process.execPath.replace(/'/g,"'\\''")}' account.cjs`)+'\r');await vi.waitFor(()=>expect(output).toContain('ACCOUNT_'+id),{timeout:10000});await pty.close();}
 },20000);

});
