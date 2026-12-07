import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,realpath,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {redactText} from '@remote/protocol';
import type {ScriptRegistry} from './script-registry.js';
import type {ExecutionLedger,ProcessIdentity} from './ledger.js';
import {NativeProcessInspector,sameProcess,descendants,type ProcessInspector} from './processes.js';
import {analysisEnvironment} from './codex-execution.js';
import {secureDiagnosticDirectory} from './private-diagnostics.js';

export type ManagedDefinition={name:string;executable:string;args:string[];cwd?:string};
type RecordValue={projectId:string;name:string;fingerprint:string;directory:string;root?:ProcessIdentity;status:'starting'|'running'|'stopped'|'unknown';startedAt:number};
type Plan={id:string;projectId:string;definition:ManagedDefinition;expiresAt:number};
// A separate detached owner keeps the app and bounded logs alive after Codex/Agent exit.
// No environment is serialized; credential-like command arguments are rejected.
const worker=String.raw`
const fs=require('node:fs'),{spawn}=require('node:child_process'),path=require('node:path');
const dir=process.argv[1],job=JSON.parse(fs.readFileSync(path.join(dir,'request.json'),'utf8'));
let text='',closed=false;
function receipt(value){const temp=path.join(dir,'state.tmp');fs.writeFileSync(temp,JSON.stringify(value),{mode:0o600});fs.renameSync(temp,path.join(dir,'state.json'));}
function output(b){text=(text+b.toString('utf8')).slice(-32768);fs.writeFileSync(path.join(dir,'output.log'),text,{mode:0o600});}
setInterval(()=>{},60000);
const child=spawn(job.executable,job.args,{cwd:job.cwd,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
child.stdout.on('data',output);child.stderr.on('data',output);
child.on('error',error=>{receipt({status:'exited',code:['ENOENT','EACCES','EPERM','ENOEXEC'].includes(error.code)?error.code:'APP_SPAWN_FAILED'});closed=true;});
child.on('spawn',()=>receipt({status:'running',pid:child.pid}));
child.on('close',(code,signal)=>{if(!closed)receipt({status:'exited',exitCode:code,signal});});
`;
const inside=(root:string,file:string)=>{const relative=path.relative(root,file);return relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));};
export class ManagedProcesses {
 private chain=Promise.resolve();
 constructor(private registry:ScriptRegistry,private ledger:Pick<ExecutionLedger,'workflow'>,private directory:string,private inspector:ProcessInspector=new NativeProcessInspector()){}
 private key(projectId:string,name:string){return 'managed-process:'+projectId+':'+name;}
 private index(projectId:string):string[]{return this.ledger.workflow('managed-process-index:'+projectId)??[];}
 private save(row:RecordValue){this.ledger.workflow(this.key(row.projectId,row.name),row);const names=this.index(row.projectId);if(!names.includes(row.name))this.ledger.workflow('managed-process-index:'+row.projectId,[...names,row.name]);}
 async plan(projectId:string,input:ManagedDefinition){
  const project=this.registry.project(projectId);if(!project)throw new Error('UNKNOWN_PROJECT');
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(input.name)||!path.isAbsolute(input.executable)||input.args.length>32||input.args.some(v=>v.length>1024||/[\r\n\0]/.test(v)))throw new Error('PROCESS_DEFINITION_INVALID');
  if(redactText(JSON.stringify(input.args))!==JSON.stringify(input.args))throw new Error('PROCESS_ARGUMENT_SECRET_DENIED');
  const executable=await realpath(input.executable),cwd=await realpath(path.resolve(project.path,input.cwd??'.'));
  if(!inside(project.path,cwd)||/\.(cmd|bat|ps1)$/i.test(executable))throw new Error('PROCESS_PATH_DENIED');
  const plan:Plan={id:randomUUID(),projectId,definition:{name:input.name,executable,args:input.args,cwd},expiresAt:Date.now()+300000};
  this.ledger.workflow('managed-process-review:'+plan.id,plan);
  return{reviewId:plan.id,expiresAt:plan.expiresAt,...plan.definition,persistence:'independent-of-codex-and-agent; no automatic restart after crash/reboot'};
 }
 async status(projectId:string,name:string){
  const row=this.ledger.workflow(this.key(projectId,name)) as RecordValue|undefined;if(!row)return{name,status:'not_registered'};
  const list=await this.inspector.list();const alive=row.root&&list.some(p=>sameProcess(p,row.root!));
  let receipt:any;try{receipt=JSON.parse(await readFile(path.join(row.directory,'state.json'),'utf8'));}catch{}
  // An absent owner cannot prove orphan descendants are gone. Never auto-start over it.
  const status=row.status==='stopped'?'stopped':alive?(receipt?.status==='exited'?'exited':'running'):'unknown';
  return{name,status,pid:alive&&typeof receipt?.pid==='number'?receipt.pid:undefined,ownerPid:alive?row.root?.pid:undefined,application:row.status==='stopped'?'stopped':!alive?'unconfirmed':receipt?.status==='exited'?'exited':receipt?.status==='running'?'running':'unconfirmed',exitCode:typeof receipt?.exitCode==='number'?receipt.exitCode:undefined,errorCode:['ENOENT','EACCES','EPERM','ENOEXEC','APP_SPAWN_FAILED'].includes(receipt?.code)?receipt.code:undefined};
 }
 async list(projectId:string){if(!this.registry.project(projectId))throw new Error('UNKNOWN_PROJECT');return Promise.all(this.index(projectId).map(name=>this.status(projectId,name)));}
 async logs(projectId:string,name:string){const row=this.ledger.workflow(this.key(projectId,name)) as RecordValue|undefined;if(!row)throw new Error('PROCESS_NOT_REGISTERED');const text=redactText(await readFile(path.join(row.directory,'output.log'),'utf8').catch(()=>''));let tail=Array.from(text).slice(-8000).join('');while(Buffer.byteLength(JSON.stringify({name,text:tail,truncated:true}))>10000)tail=tail.slice(Math.ceil(tail.length/4));return{name,text:tail,truncated:tail.length<text.length};}
 private serialize<T>(fn:()=>Promise<T>):Promise<T>{const work=this.chain.then(fn);this.chain=work.then(()=>{},()=>{});return work;}
 start(projectId:string,reviewId:string){return this.serialize(async()=>{
  const plan=this.ledger.workflow('managed-process-review:'+reviewId) as Plan|undefined;
  if(!plan||plan.projectId!==projectId||plan.expiresAt<Date.now())throw new Error('PROCESS_REVIEW_EXPIRED');
  this.ledger.workflow('managed-process-review:'+reviewId,null);
  const {definition}=plan,fingerprint=createHash('sha256').update(JSON.stringify(definition)).digest('hex');
  const old=this.ledger.workflow(this.key(projectId,definition.name)) as RecordValue|undefined;
  if(old&&old.status!=='stopped'){
   const current=await this.status(projectId,definition.name);
   if(current.status==='running'&&old.fingerprint===fingerprint)return{...current,code:'ALREADY_RUNNING'};
   throw new Error(current.status==='running'?'PROCESS_DEFINITION_CHANGED':current.status==='exited'?'PROCESS_EXITED_STOP_BEFORE_RESTART':'PROCESS_RECOVERY_REQUIRED');
  }
  if(this.index(projectId).length>=16&&!old)throw new Error('PROCESS_LIMIT');
  // Revalidate canonical paths after review: a changed symlink cannot redirect startup.
  const project=this.registry.project(projectId);if(!project||await realpath(definition.cwd!)!==definition.cwd||!inside(project.path,definition.cwd!)||await realpath(definition.executable)!==definition.executable)throw new Error('PROCESS_PATH_CHANGED');
  const directory=path.join(this.directory,'managed-processes',randomUUID());await mkdir(directory,{recursive:true,mode:0o700});await secureDiagnosticDirectory(directory);
  await writeFile(path.join(directory,'request.json'),JSON.stringify(definition),{mode:0o600,flag:'wx'});
  const row:RecordValue={projectId,name:definition.name,fingerprint,directory,status:'starting',startedAt:Date.now()};this.save(row);
  const child=spawn(process.execPath,['-e',worker,directory],{cwd:definition.cwd,env:analysisEnvironment(),shell:false,windowsHide:true,detached:true,stdio:'ignore'});
  try{
   await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',()=>reject(new Error('PROCESS_START_FAILED')));});child.unref();
   for(let i=0;i<10;i++){row.root=(await this.inspector.list()).find(p=>p.pid===child.pid);if(row.root)break;await new Promise(resolve=>setTimeout(resolve,50));}
   row.status=row.root?'running':'unknown';this.save(row);if(!row.root)throw new Error('PROCESS_START_UNVERIFIED');
   for(let i=0;i<20;i++){try{await readFile(path.join(directory,'state.json'));break;}catch{await new Promise(resolve=>setTimeout(resolve,50));}}
   const current=await this.status(projectId,definition.name);
   return{...current,code:current.application==='exited'?'APP_EXITED':'STARTED',persistent:true};
  }catch(error){row.status='unknown';this.save(row);throw error;}
 });}
 stop(projectId:string,name:string){return this.serialize(async()=>{
  const row=this.ledger.workflow(this.key(projectId,name)) as RecordValue|undefined;if(!row)throw new Error('PROCESS_NOT_REGISTERED');
  if(row.status==='stopped')return{name,status:'stopped',code:'NOT_RUNNING'};
  const list=await this.inspector.list();if(!row.root||!list.some(p=>sameProcess(p,row.root!)))throw new Error('PROCESS_RECOVERY_REQUIRED');
  await this.inspector.stopTree(row.root,descendants(row.root,list));row.status='stopped';this.save(row);return{name,status:'stopped',code:'STOPPED'};
 });}
}
