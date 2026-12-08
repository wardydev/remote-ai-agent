const known=new Set(['WORKSPACE_MISMATCH','UNKNOWN_SESSION','EVENT_TOO_LARGE','ARTIFACT_INVALID','ARTIFACT_METADATA_TOO_LARGE']);
const sql=new Set(['ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR','ER_ACCESS_DENIED_ERROR','ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT','ECONNREFUSED','ETIMEDOUT','PROTOCOL_CONNECTION_LOST']);
export function miniFailureCode(error:unknown):string {
 const value=error as {message?:unknown;code?:unknown};
 if(typeof value?.message==='string'&&known.has(value.message))return value.message;
 if(typeof value?.code==='string'&&sql.has(value.code))return value.code;
 if(error instanceof SyntaxError)return 'INVALID_EVENT_JSON';
 if(typeof value?.message==='string'&&/unable to authenticate data|invalid authentication tag|bad decrypt/i.test(value.message))return 'MINI_DATA_DECRYPT_FAILED';
 return 'MINI_EVENT_PERSISTENCE_FAILED';
}
/** Failed sessions back off without acknowledging, deleting or replaying effects. */
export class MiniFailureDiagnostics {
 private failures=new Map<string,{until:number;code:string}>();
 private logs=new Map<string,{at:number;suppressed:number}>();
 constructor(private report:(value:{agentId:string;sessionId:string;code:string;suppressed:number})=>void,private now=Date.now){}
 shouldAttempt(agentId:string,sessionId:string){const failure=this.failures.get(agentId+':'+sessionId);if(!failure||this.now()>=failure.until)return true;
  const log=this.logs.get(agentId+':'+failure.code);if(log)log.suppressed++;return false;
 }
 success(agentId:string,sessionId:string){this.failures.delete(agentId+':'+sessionId);}
 failure(agentId:string,sessionId:string,error:unknown){const code=miniFailureCode(error),time=this.now(),key=agentId+':'+code;
  if(this.failures.size>=256)this.failures.delete(this.failures.keys().next().value!);
  this.failures.set(agentId+':'+sessionId,{until:time+5000,code});
  const previous=this.logs.get(key);if(!previous||time-previous.at>=30000){this.report({agentId,sessionId,code,suppressed:previous?.suppressed??0});if(this.logs.size>=128)this.logs.delete(this.logs.keys().next().value!);this.logs.set(key,{at:time,suppressed:0});}else previous.suppressed++;
 }
}
