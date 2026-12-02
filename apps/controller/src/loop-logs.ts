import {mkdirSync,lstatSync,chmodSync,openSync,writeSync,closeSync,readdirSync,unlinkSync,rmdirSync,constants} from 'node:fs';
import path from 'node:path';
import {z} from 'zod';
import {redactText,taskResultSchema} from '@remote/protocol';
import {loopStages,osCodes,safeFailureCode,type LoopLogs,type LoopRunLog,type LoopDiagnosticEvent} from './loop-diagnostics.js';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const dateName=/^\d{4}-\d{2}-\d{2}$/;
const fileName=/^([a-f0-9-]{36})(?:\.([1-3]))?\.txt$/i;
const tools=new Set(['files','task_read','process_read','investigate','prepare_action','approve_pending']);
const states=new Set(['running','queued','dispatched','accepted','awaiting_approval','completed','failed','unknown','cancelled','expired','stopped','interrupted']);
const fieldNames=new Set('operation query path line action scriptId lines question kind parentTaskId testId entrypoint ids taskId id type function name arguments tool_calls index unknown'.split(' '));
const validationCodes=new Set<string>(Object.values(z.ZodIssueCode));
/** Diagnostic metadata only; never serializes arbitrary errors, arguments or results. */
function metadata(event:LoopDiagnosticEvent,models:string[],secrets:string[]):string {
 const values:string[]=[];
 for(const key of ['step','durationMs','inputBytes','responseBytes','messageCount','toolCallCount','attempt','budgetMs','delayMs'] as const){const value=event[key];if(typeof value==='number'&&Number.isFinite(value)&&value>=0)values.push(`${key.toUpperCase()}=${Math.min(Math.round(value),1_000_000_000)}`);}
 for(const field of ['model','fromModel','toModel'] as const){const value=event[field];if(value)values.push(field.replace(/Model$/,'_MODEL').toUpperCase()+'='+(models.includes(value)&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]{1,160}$/.test(value)&&redactText(value,secrets)===value?value:'UNKNOWN'));}
 if(loopStages.includes(event.stage))values.push('STAGE='+event.stage);
 if(['START','SUCCESS','ERROR','CREATED','STATE','DUPLICATE','END'].includes(event.event))values.push('EVENT='+event.event);
 if(event.tool)values.push('TOOL='+(tools.has(event.tool)?event.tool:'UNKNOWN'));
 if(event.code&&safeFailureCode(event.code))values.push('CAUSE='+event.code);
 if(event.httpStatus&&event.httpStatus>=100&&event.httpStatus<=599)values.push('HTTP='+Math.floor(event.httpStatus));
 if(event.osCode&&(osCodes.has(event.osCode)||/^ER_(?:ACCESS_DENIED_ERROR|NO_SUCH_TABLE|BAD_FIELD_ERROR|LOCK_WAIT_TIMEOUT|LOCK_DEADLOCK|CON_COUNT_ERROR)$/.test(event.osCode)))values.push('OS_CODE='+event.osCode);
 if(event.errorType&&['ZOD_ERROR','SYNTAX_ERROR','TIMEOUT','ABORT','TYPE_ERROR','ERROR','UNKNOWN'].includes(event.errorType))values.push('ERROR_TYPE='+event.errorType);
 if(event.taskId&&uuid.test(event.taskId))values.push('TASK_ID='+event.taskId);
 if(event.taskStatus&&states.has(event.taskStatus))values.push('TASK_STATUS='+event.taskStatus);
 if(event.processStatus&&states.has(event.processStatus))values.push('PROCESS_STATUS='+event.processStatus);
 if(event.resultCode&&taskResultSchema.shape.code.safeParse(event.resultCode).success)values.push('RESULT='+event.resultCode);
 if(event.finishReason)values.push('FINISH_REASON='+(['stop','tool_calls','length','content_filter'].includes(event.finishReason)?event.finishReason:'UNKNOWN'));
 if(event.validationFields)values.push('FIELDS='+event.validationFields.slice(0,12).map(field=>fieldNames.has(field)?field:'unknown').join(','));
 if(event.validationCodes)values.push('VALIDATION='+event.validationCodes.filter(code=>validationCodes.has(code)).slice(0,8).join(','));
 return values.join(' ');
}
export class FileLoopLogs implements LoopLogs {
 private active=new Set<string>();private warned=false;
 constructor(readonly directory:string,private retentionDays=7,private secrets:string[]=[],private warn:()=>void=()=>{},private maxBytes=65536,private maxFiles=1000,private models:string[]=[]){}
 private failed(){if(!this.warned){this.warned=true;try{this.warn();}catch{}}}
 private folder(directory:string){mkdirSync(directory,{recursive:true,mode:0o700});const stat=lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())throw new Error('UNSAFE_LOG_DIRECTORY');chmodSync(directory,0o700);}
 private prune(){
  const files:Array<{name:string;time:number}>=[];const cutoff=Date.now()-this.retentionDays*86400000;
  for(const day of readdirSync(this.directory).filter(name=>dateName.test(name))){const dir=path.join(this.directory,day);const stat=lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())continue;
   for(const name of readdirSync(dir)){const match=fileName.exec(name);if(!match||this.active.has(match[1]!))continue;const file=path.join(dir,name),info=lstatSync(file);if(!info.isFile()||info.isSymbolicLink())continue;if(info.mtimeMs<cutoff)unlinkSync(file);else files.push({name:file,time:info.mtimeMs});}
   if(!readdirSync(dir).length)rmdirSync(dir);
  }
  files.sort((a,b)=>b.time-a.time);for(const file of files.slice(this.maxFiles))unlinkSync(file.name);
 }
 start(id:string,project:string):LoopRunLog{
  let fd:number|undefined,bytes=0,part=1,disabled=false;const day=new Date().toISOString().slice(0,10);const closeFd=()=>{if(fd!==undefined){const current=fd;fd=undefined;closeSync(current);}};
  const open=()=>{const file=path.join(this.directory,day,`${id}${part===1?'':'.'+part}.txt`);fd=openSync(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);bytes=0;};
  try{if(!uuid.test(id))throw new Error('INVALID_LOG_ID');this.folder(this.directory);this.prune();this.folder(path.join(this.directory,day));this.active.add(id);open();
   const safeProject=redactText(project,this.secrets);const header=`${new Date().toISOString()} RUN_ID=${id} PROJECT=${/^[A-Za-z0-9_-]{1,64}$/.test(safeProject)?safeProject:'REDACTED'}\n`;writeSync(fd!,header);bytes+=Buffer.byteLength(header);
  }catch{disabled=true;try{closeFd();}catch{}this.failed();}
  const emit=(event:LoopDiagnosticEvent)=>{if(disabled)return;try{const line=`${new Date().toISOString()} ${metadata(event,this.models,this.secrets)}\n`,size=Buffer.byteLength(line);if(bytes+size>this.maxBytes-80){if(part>=3){writeSync(fd!,'LOG_LIMIT_REACHED: further diagnostic events omitted\n');disabled=true;closeFd();return;}closeFd();part++;open();}writeSync(fd!,line);bytes+=size;}catch{disabled=true;try{closeFd();}catch{}this.failed();}};
  return{emit,close:()=>{disabled=true;try{closeFd();this.active.delete(id);this.prune();}catch{this.failed();}}};
 }
}
