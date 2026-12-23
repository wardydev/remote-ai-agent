import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,writeFileSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {ExecutionLedger} from '../apps/agent/src/ledger.js';
import {ScriptRegistry} from '../apps/agent/src/script-registry.js';
import {ScriptSupervisor} from '../apps/agent/src/supervisor.js';
import {WorkerLogs} from '../apps/agent/src/logs.js';
import type {ScriptTask} from '../packages/protocol/src/index.js';
let php='';try{php=realpathSync(execFileSync('php',['-r','echo PHP_BINARY;'],{encoding:'utf8',timeout:5000}));}catch{}
it.skipIf(!php)('controls a real harmless PHP notification fixture across ledger replacement without duplicate processes',async()=>{
 const dir=realpathSync(mkdtempSync(path.join(os.tmpdir(),'notification-php-'))),registryFile=path.join(dir,'registry.json'),db=path.join(dir,'ledger.sqlite');
 writeFileSync(path.join(dir,'notify.php'),'<?php echo "notification-fixture-ready\\n"; while(true) { usleep(100000); }');
 writeFileSync(registryFile,JSON.stringify({configRevision:1,allowedExecutables:[php],projects:[{id:'notifications',name:'Fixture',path:dir,scripts:[{id:'notify',runtime:'php',entrypoint:'notify.php',executable:php,args:['notify.php'],workingDirectory:dir,type:'long-running'}]}]}));
 const registry=new ScriptRegistry(registryFile),logs=new WorkerLogs(path.join(dir,'logs'),[]);let ledger=new ExecutionLedger(db),supervisor=new ScriptSupervisor(registry,ledger,logs,'fixture-secret');
 const run=async(action:ScriptTask['payload']['action'])=>{const task:ScriptTask={id:randomUUID(),actorId:'123',expiresAt:new Date(Date.now()+120000).toISOString(),payload:{action,projectId:'notifications',scriptId:'notify',configRevision:registry.snapshot.configRevision,lines:50,...(['stop','restart'].includes(action)?{plan:['notify']}:{})}};await supervisor.execute(task);return ledger.get(task.id)?.result;};
 try{
  const started=await run('start');expect(started?.code).toBe('STARTED');const firstPid=started?.pid;
  expect((await run('start'))?.pid).toBe(firstPid);
  await expect.poll(async()=>(await run('logs'))?.text).toContain('notification-fixture-ready');
  ledger.close();ledger=new ExecutionLedger(db);supervisor=new ScriptSupervisor(registry,ledger,logs,'fixture-secret');
  expect(await run('status')).toMatchObject({processStatus:'running',pid:firstPid});
  const restarted=await run('restart');expect(restarted?.processStatus).toBe('running');expect(restarted?.pid).not.toBe(firstPid);
  expect((await run('stop'))?.processStatus).toBe('stopped');expect((await run('status'))?.processStatus).toBe('stopped');
 }finally{try{await run('stop');}finally{ledger.close();rmSync(dir,{recursive:true,force:true});}}
},20000);
