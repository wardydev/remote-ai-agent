import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {afterEach,describe,expect,it} from 'vitest';
const run=promisify(execFile),dirs:string[]=[];
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
describe('read-only Mini App local inspection',()=>{
 it('reports retained history and quarantine metadata without changing the journal or exposing content',async()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'mini-inspection-'));dirs.push(dir);const file=path.join(dir,'agent.sqlite'),id=randomUUID(),db=new DatabaseSync(file);
  db.exec('CREATE TABLE workflow_records(id TEXT PRIMARY KEY,value TEXT)');db.prepare('INSERT INTO workflow_records VALUES(?,?)').run('mini:'+id,JSON.stringify({projectId:'demo',actorId:'123',threadId:'private-thread',cwd:'/private/path',status:'interrupted',outbox:[{body:'private-body'}],deliveryHold:{sessionId:id,sequence:1,code:'UNKNOWN_SESSION'}}));db.close();
  const hash=()=>createHash('sha256').update(readFileSync(file)).digest('hex'),before=hash();
  const {stdout}=await run(process.execPath,['--import','tsx','scripts/inspect-mini-session.ts',id],{env:{...process.env,ENV_FILE:path.join(dir,'absent.env'),AGENT_DATA_DIR:dir,AGENT_ID:'rdp-01'}});
  expect(JSON.parse(stdout)).toMatchObject({sessionId:id,agentId:'rdp-01',projectId:'demo',threadRetained:true,retainedPackets:1,deliveryHold:{code:'UNKNOWN_SESSION',sequence:1}});
  expect(stdout).not.toMatch(/private-thread|private-body|private\/path/);expect(hash()).toBe(before);
 });
 it('refuses an invalid UUID instead of creating a database or printing raw errors',async()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'mini-inspection-'));dirs.push(dir);
  await expect(run(process.execPath,['--import','tsx','scripts/inspect-mini-session.ts','invalid'],{env:{...process.env,ENV_FILE:path.join(dir,'absent.env'),AGENT_DATA_DIR:dir}})).rejects.toMatchObject({code:1,stderr:expect.stringContaining('MINI_INSPECTION_FAILED')});
 });
});
