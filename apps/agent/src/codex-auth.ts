import { createHmac,randomUUID } from 'node:crypto';
import { z } from 'zod';
import { authTerminal,codexAuthStateSchema,codexAuthChallengeSchema,type CodexAuthCommand,type CodexAuthProgress,type CodexAuthState,type CodexAuthChallenge } from '@remote/protocol';
import { ExecutionLedger,type ProcessIdentity } from './ledger.js';
import { AuthRpcError,CodexAuthRpc,authError,type AuthSession } from './codex-auth-rpc.js';
import { probeCodexModel } from './codex-auth-probe.js';
import { NativeProcessInspector,sameProcess,descendants,type ProcessInspector } from './processes.js';
const accountSchema=z.object({account:z.object({type:z.string(),email:z.string().max(254).nullable().optional(),planType:z.string().nullable().optional()}).nullable(),userId:z.string().max(300).nullable().optional(),workspaceRouting:z.object({chatgptAccountId:z.string().max(300)}).nullable().optional()});
export function accountState(input:unknown,previous:CodexAuthState,secret:string):CodexAuthState{
 const value=accountSchema.safeParse(input);if(!value.success)throw new AuthRpcError('RPC_FAILED');
 if(!value.data.account)return {generation:previous.fingerprint||previous.status==='signed_in'?randomUUID():previous.generation,status:'signed_out',readiness:'unchecked',checkedAt:new Date().toISOString()};
 const account=value.data.account;if(account.type!=='chatgpt')throw new AuthRpcError('UNSUPPORTED_ACCOUNT');
 const identifier=value.data.userId??account.email?.trim().toLowerCase();
 const fingerprint=identifier?createHmac('sha256',secret).update(JSON.stringify([identifier,value.data.workspaceRouting?.chatgptAccountId??null])).digest('hex'):undefined;
 const match=/^([A-Za-z0-9])[^@]*@([A-Za-z0-9])[^@]*\.([A-Za-z]{2,10})$/.exec(account.email??'');
 const plan=codexAuthStateSchema.shape.plan.safeParse(account.planType??'unknown');
 return {generation:fingerprint!==previous.fingerprint?randomUUID():previous.generation,status:'signed_in',readiness:fingerprint===previous.fingerprint&&previous.readiness==='ready'?'ready':'unchecked',
  fingerprint,accountMasked:match?`${match[1]}***@${match[2]}***.${match[3]}`:undefined,plan:plan.success?plan.data:'unknown',checkedAt:new Date().toISOString(),...(!fingerprint?{error:'IDENTITY_UNAVAILABLE' as const}:{})};
}
export class CodexAuthCoordinator {
 private current:CodexAuthState;private active?:{command:CodexAuthCommand;abort:AbortController;loginId?:string;challenge?:CodexAuthChallenge};private work?:Promise<void>;private stopping=false;private recovering=false;
 credentialStore?:'file'|'auto'|'keyring';
 constructor(private readonly ledger:ExecutionLedger,private readonly secret:string,private readonly options:{executable?:string;quiesceUsage:()=>Promise<boolean>;session?:()=>AuthSession;probe?:typeof probeCodexModel;inspector?:ProcessInspector}){
  const previous=ledger.authState();this.current={...(previous??{generation:randomUUID(),checkedAt:new Date().toISOString()}),status:'unknown',readiness:'unchecked'};this.ledger.authState(this.current);
 }
 state():CodexAuthState{return {...this.current};}
 busy():boolean{return !!this.active||this.recovering||this.ledger.authPending().length>0;}
 blocksAnalysis():boolean{return this.busy()||this.current.status!=='signed_in';}
 challenge():CodexAuthChallenge|undefined{const value=this.active?.challenge;return value&&!this.active?.abort.signal.aborted&&Date.parse(value.expiresAt)>Date.now()?{...value}:undefined;}
 activeId():string|undefined{return this.active?.command.id??this.ledger.authPending()[0]?.progress.command.id;}
 private stateUpdate(state:CodexAuthState):void{
  const safe=codexAuthStateSchema.parse(state);if(safe.generation!==this.current.generation)this.ledger.clearAnalysisContexts();this.ledger.authState(safe);this.current=safe;
 }
 private emit(command:CodexAuthCommand,status:CodexAuthProgress['status'],code:CodexAuthProgress['code'],identityChanged?:boolean):void{
  const previous=this.ledger.authOperation(command.id);
  this.ledger.authOperation(command.id,{identity:previous?.identity??null,ack:previous?.ack??0,progress:{command,status,code,state:this.state(),sequence:(previous?.progress.sequence??0)+1,observedAt:new Date().toISOString(),...(identityChanged===undefined?{}:{identityChanged})}});
 }
 private identity(command:CodexAuthCommand,value:ProcessIdentity|null):void{const row=this.ledger.authOperation(command.id);if(row)this.ledger.authOperation(command.id,{...row,identity:value});}
 execute(command:CodexAuthCommand):void{
  const previous=this.ledger.authOperation(command.id);if(previous)return;
  if(this.stopping)return;
  if(Date.parse(command.expiresAt)<=Date.now()||Date.parse(command.expiresAt)>Date.now()+610000){this.emit(command,'expired','LOGIN_EXPIRED');return;}
  if(this.busy()||this.ledger.hasAnalysis()){this.emit(command,'failed','BUSY');return;}
  this.active={command,abort:new AbortController()};this.emit(command,'preparing','OK');
  this.work=this.run(command).catch(()=>{/* local journal/lease failure: no raw provider diagnostics */}).finally(()=>{this.active=undefined;this.work=undefined;});
 }
 cancel(id:string,actor:string):void{if(this.active?.command.id===id&&this.active.command.actorId===actor)this.active.abort.abort();}
 private async open(command:CodexAuthCommand):Promise<AuthSession>{
  const session=this.options.session?.()??new CodexAuthRpc(this.options.executable);
  // Save reference before start so startup/config errors also close the child.
  this.session=session;await session.start(identity=>this.identity(command,identity));this.credentialStore=session.credentialStore;
  if(!this.credentialStore)throw new AuthRpcError('UNSUPPORTED');return session;
 }
 private session?:AuthSession;
 private async read(session:AuthSession):Promise<void>{this.stateUpdate(accountState(await session.request('account/read',{refreshToken:false}),this.current,this.secret));}
 private async limits(session:AuthSession):Promise<void>{
  if(this.current.status!=='signed_in')return;
  try{const raw=await session.request('account/rateLimits/read') as {rateLimits?:{primary?:{usedPercent?:unknown};secondary?:{usedPercent?:unknown}};rateLimitsByLimitId?:Record<string,{primary?:{usedPercent?:unknown};secondary?:{usedPercent?:unknown}}>};
   const buckets=Object.values(raw.rateLimitsByLimitId??{});if(raw.rateLimits)buckets.push(raw.rateLimits);
   const values=buckets.flatMap(value=>[value.primary?.usedPercent,value.secondary?.usedPercent]).filter((value):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100);
   if(!values.length)throw new AuthRpcError('RPC_FAILED');
   this.stateUpdate({...this.current,readiness:values.some(value=>value>=100)?'limited':this.current.readiness==='ready'?'ready':'unchecked',error:values.some(value=>value>=100)?'RATE_LIMIT':this.current.error,checkedAt:new Date().toISOString()});
  }catch(error){this.stateUpdate({...this.current,readiness:'unavailable',error:authError(error)});}
 }
 private async run(command:CodexAuthCommand):Promise<void>{
  let status:CodexAuthProgress['status']='succeeded';let code:CodexAuthProgress['code']='OK';let before:string|undefined;
  try{
   if(!await this.options.quiesceUsage())throw new AuthRpcError('BUSY');
   if(this.active!.abort.signal.aborted)throw new AuthRpcError('CANCELLED');
   let session=await this.open(command);await this.read(session);before=this.current.fingerprint;
   if(command.action==='check'){await this.limits(session);}
   else if(command.action==='connect'&&this.current.status==='signed_in'){code='ALREADY_CONNECTED';await this.limits(session);}
   else if(command.action==='test'){
    if(this.current.status!=='signed_in')throw new AuthRpcError('NOT_AUTHENTICATED');if(!this.current.fingerprint)throw new AuthRpcError('IDENTITY_UNAVAILABLE');
    this.emit(command,'verifying','OK');await session.close();this.session=undefined;this.identity(command,null);
    code=await (this.options.probe??probeCodexModel)({executable:this.options.executable,credentialStore:this.credentialStore,signal:this.active!.abort.signal,deadline:Math.min(Date.parse(command.expiresAt),Date.now()+45000),onIdentity:identity=>this.identity(command,identity)});
    this.identity(command,null);session=await this.open(command);await this.read(session);
    if(this.current.fingerprint!==before)throw new AuthRpcError('IDENTITY_CHANGED');
    this.stateUpdate({...this.current,readiness:code==='OK'?'ready':code==='RATE_LIMIT'?'limited':'unavailable',error:code==='OK'?undefined:code});
    if(code!=='OK')status='failed';
   }else{
    if(command.action==='switch'||command.action==='logout'){
     this.stateUpdate({...this.current,generation:randomUUID(),status:'switching',readiness:'unchecked'});this.emit(command,'logging_out','OK');
     await session.request('account/logout');await this.read(session);
     if(this.current.status!=='signed_out')throw new AuthRpcError('RPC_FAILED');
    }
    if(command.action!=='logout'){
     if(this.active!.abort.signal.aborted)throw new AuthRpcError('CANCELLED');
     this.stateUpdate({...this.current,generation:randomUUID(),status:'switching',readiness:'unchecked'});
     const response=z.object({type:z.literal('chatgptDeviceCode'),loginId:z.string().min(1).max(200),verificationUrl:z.literal('https://auth.openai.com/codex/device'),userCode:z.string().regex(/^[A-Z0-9-]{6,32}$/)}).safeParse(await session.request('account/login/start',{type:'chatgptDeviceCode'}));
     if(!response.success)throw new AuthRpcError('UNSUPPORTED');
     this.active!.loginId=response.data.loginId;
     this.active!.challenge=codexAuthChallengeSchema.parse({operationId:command.id,actorId:command.actorId,generation:this.current.generation,expiresAt:command.expiresAt,verificationUrl:response.data.verificationUrl,userCode:response.data.userCode});
     this.emit(command,'waiting_user','OK');
     await session.waitLogin(response.data.loginId,this.active!.abort.signal,Date.parse(command.expiresAt));this.active!.challenge=undefined;
     this.emit(command,'verifying','OK');await this.read(session);
     if(this.current.status!=='signed_in')throw new AuthRpcError('NOT_AUTHENTICATED');
     code=command.action==='switch'&&before&&this.current.fingerprint===before?'SAME_ACCOUNT':'OK';await this.limits(session);
    }
   }
   if(this.active!.abort.signal.aborted)throw new AuthRpcError('CANCELLED');
  }catch(error){
   code=authError(error);if(this.stopping&&code==='CANCELLED')code='INTERRUPTED';status=code==='CANCELLED'?'cancelled':code==='INTERRUPTED'?'interrupted':code==='LOGIN_EXPIRED'?'expired':code==='PROCESS_UNKNOWN'?'unknown':'failed';
   if(this.active?.loginId&&this.session){
    this.active.challenge=undefined;
    try{await this.session.request('account/login/cancel',{loginId:this.active.loginId});
     // Cancellation cleans up a login that may have completed concurrently.
     await this.session.request('account/logout');await this.read(this.session);
    }catch{this.stateUpdate({...this.current,generation:randomUUID(),status:'unknown',readiness:'unavailable',error:code});}
   }else if(!['BUSY','CANCELLED'].includes(code)){this.stateUpdate({...this.current,generation:randomUUID(),status:'unknown',readiness:'unavailable',error:code});}
  }finally{
   if(this.active)this.active.challenge=undefined;
   if(this.session){try{await this.session.close();this.identity(command,null);}catch{status='unknown';code='PROCESS_UNKNOWN';this.stateUpdate({...this.current,status:'unknown',readiness:'unavailable',error:code});}this.session=undefined;}
   this.emit(command,status,code,before&&this.current.fingerprint?before!==this.current.fingerprint:undefined);
  }
 }
 async recover():Promise<void>{
  if(this.active||this.recovering)return;this.recovering=true;
  try{for(const row of this.ledger.authPending()){
   const inspector=this.options.inspector??new NativeProcessInspector();
   if(row.identity){try{const list=await inspector.list();if(list.some(value=>value.pid===row.identity!.pid&&value.createdAt===row.identity!.createdAt&&!sameProcess(value,row.identity!)))continue;if(list.some(value=>sameProcess(value,row.identity!)))await inspector.stopTree(row.identity,descendants(row.identity,list));
    if((await inspector.list()).some(value=>value.pid===row.identity!.pid&&value.createdAt===row.identity!.createdAt))continue;
   }catch{continue;}}
   else if(row.progress.status==='unknown')continue;
   this.identity(row.progress.command,null);this.stateUpdate({...this.current,generation:randomUUID(),status:'unknown',readiness:'unchecked',error:'INTERRUPTED'});this.emit(row.progress.command,'interrupted','INTERRUPTED');
  }}finally{this.recovering=false;}
 }
 async stop():Promise<void>{this.stopping=true;this.active?.abort.abort();await this.work;while(this.recovering)await new Promise(resolve=>setTimeout(resolve,20));}
}
