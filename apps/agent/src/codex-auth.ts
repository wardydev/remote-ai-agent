import { createHmac,randomUUID,type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { authTerminal,codexAuthStateSchema,codexAuthChallengeSchema,type CodexAuthCommand,type CodexAuthProgress,type CodexAuthState,type CodexAuthChallenge,type CodexAuthTransferBundle,type CodexAuthTransferOffer } from '@remote/protocol';
import { ExecutionLedger,type ProcessIdentity } from './ledger.js';
import { AuthRpcError,CodexAuthRpc,authError,type AuthSession } from './codex-auth-rpc.js';
import {CodexAuthCache,transferIdentity,transferKeys,sealTransfer,openTransfer} from './codex-auth-transfer.js';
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
 private offer?:CodexAuthTransferOffer;private receiver?:{privateKey:KeyObject;bundle?:CodexAuthTransferBundle};private bundles:CodexAuthTransferBundle[]=[];private lastAccount:unknown;
 credentialStore?:'file'|'auto'|'keyring';
 constructor(private readonly ledger:ExecutionLedger,private readonly secret:string,private readonly options:{executable?:string;agentId?:string;cache?:CodexAuthCache;quiesceUsage:()=>Promise<boolean>;session?:()=>AuthSession;probe?:typeof probeCodexModel;inspector?:ProcessInspector}){
  const previous=ledger.authState();this.current={...(previous??{generation:randomUUID(),checkedAt:new Date().toISOString()}),status:'unknown',readiness:'unchecked'};this.ledger.authState(this.current);
 }
 state():CodexAuthState{return {...this.current};}
 busy():boolean{return this.transferBundles().length>0||!!this.active||this.recovering||this.ledger.authPending().length>0;}
 blocksAnalysis():boolean{return this.busy()||this.current.status!=='signed_in';}
 challenge():CodexAuthChallenge|undefined{const value=this.active?.challenge;return value&&!this.active?.abort.signal.aborted&&Date.parse(value.expiresAt)>Date.now()?{...value}:undefined;}
 transferOffer():CodexAuthTransferOffer|undefined{return this.active&&!this.active.abort.signal.aborted?this.offer:undefined;}
 transferBundles():CodexAuthTransferBundle[]{this.bundles=this.bundles.filter(value=>Date.parse(value.expiresAt)>Date.now());return this.bundles;}
 releaseTransfer(operationId:string):void{this.bundles=this.bundles.filter(value=>value.sourceOperationId!==operationId);}
 acceptTransfer(bundle:CodexAuthTransferBundle):void{
  const command=this.active?.command;
  if(!command||command.action!=='receive'||!this.receiver||this.active!.abort.signal.aborted||bundle.operationId!==command.id||bundle.groupId!==command.transfer?.groupId||bundle.sourceAgentId!==command.transfer.sourceAgentId||bundle.targetAgentId!==this.options.agentId||bundle.expiresAt!==command.expiresAt||this.receiver.bundle)return;
  this.receiver.bundle=bundle;
 }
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
  if(this.busy()){this.emit(command,'failed','BUSY');return;}
  if(this.ledger.hasAnalysis()){this.emit(command,'failed','AUTH_TASK_ACTIVE');return;}
  if((command.transfer&&(!this.options.agentId||!['switch','share','receive'].includes(command.action)||command.action==='receive'&&command.transfer.targets?.length||command.action!=='receive'&&command.transfer.sourceAgentId!==this.options.agentId))||(['share','receive'].includes(command.action)&&!command.transfer)){this.emit(command,'failed','UNSUPPORTED');return;}
  this.active={command,abort:new AbortController()};this.emit(command,'preparing','OK');
  this.work=this.run(command).catch(()=>{/* local journal/lease failure: no raw provider diagnostics */}).finally(()=>{this.active=undefined;this.work=undefined;this.offer=undefined;this.receiver=undefined;this.lastAccount=undefined;});
 }
 cancel(id:string,actor:string):void{if(this.active?.command.id===id&&this.active.command.actorId===actor)this.active.abort.abort();}
 private async open(command:CodexAuthCommand):Promise<AuthSession>{
  const session=this.options.session?.()??new CodexAuthRpc(this.options.executable);
  // Save reference before start so startup/config errors also close the child.
  this.session=session;await session.start(identity=>this.identity(command,identity));this.credentialStore=session.credentialStore;
  if(!this.credentialStore)throw new AuthRpcError('UNSUPPORTED');return session;
 }
 private session?:AuthSession;
 private async read(session:AuthSession):Promise<void>{this.lastAccount=await session.request('account/read',{refreshToken:false});this.stateUpdate(accountState(this.lastAccount,this.current,this.secret));}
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
  let status:CodexAuthProgress['status']='succeeded';let code:CodexAuthProgress['code']='OK';let before:string|undefined;let rollback:(()=>Promise<void>)|undefined;
  try{
   if(!await this.options.quiesceUsage())throw new AuthRpcError('BUSY');
   if(this.active!.abort.signal.aborted)throw new AuthRpcError('CANCELLED');
   let session=await this.open(command);
   if(command.transfer&&session.credentialStore!=='file')throw new AuthRpcError('CREDENTIAL_STORE');
   await this.read(session);before=this.current.fingerprint;
   if(command.action==='receive'){
    await session.close();this.session=undefined;this.identity(command,null);
    const pair=transferKeys();this.receiver={privateKey:pair.privateKey};this.offer={groupId:command.transfer!.groupId,operationId:command.id,publicKey:pair.publicKey};
    while(!this.receiver.bundle){if(this.active!.abort.signal.aborted)throw new AuthRpcError('CANCELLED');if(Date.now()>=Date.parse(command.expiresAt))throw new AuthRpcError('TRANSFER_EXPIRED');await new Promise(resolve=>setTimeout(resolve,100));}
    this.offer=undefined;const data=openTransfer(this.receiver.bundle,pair.privateKey);
    if(this.active!.abort.signal.aborted)throw new AuthRpcError('CANCELLED');
    rollback=await (this.options.cache??new CodexAuthCache()).replace(data.cache);this.emit(command,'verifying','OK');
    session=await this.open(command);await this.read(session);
    if(this.current.status!=='signed_in'||transferIdentity(this.lastAccount)!==data.identity)throw new AuthRpcError('IDENTITY_CHANGED');
    await this.limits(session);
   }else if(command.action==='share'){
    if(this.current.status!=='signed_in')throw new AuthRpcError('NOT_AUTHENTICATED');await this.limits(session);
   }else if(command.action==='check'){await this.limits(session);}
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
   if(command.transfer&&this.current.readiness==='unavailable')throw new AuthRpcError(this.current.error??'RPC_FAILED');
   if(this.active!.abort.signal.aborted)throw new AuthRpcError('CANCELLED');
   if(command.transfer&&Date.now()>=Date.parse(command.expiresAt))throw new AuthRpcError('TRANSFER_EXPIRED');
  }catch(error){
   code=authError(error);if(this.stopping&&code==='CANCELLED')code='INTERRUPTED';status=code==='CANCELLED'?'cancelled':code==='INTERRUPTED'?'interrupted':['LOGIN_EXPIRED','TRANSFER_EXPIRED'].includes(code)?'expired':code==='PROCESS_UNKNOWN'?'unknown':'failed';
   if(this.active?.loginId&&this.session){
    this.active.challenge=undefined;
    try{await this.session.request('account/login/cancel',{loginId:this.active.loginId});
     // Cancellation cleans up a login that may have completed concurrently.
     await this.session.request('account/logout');await this.read(this.session);
    }catch{this.stateUpdate({...this.current,generation:randomUUID(),status:'unknown',readiness:'unavailable',error:code});}
   }else if(!['BUSY','CANCELLED','AUTH_SESSION_ACTIVE','AUTH_APPROVAL_PENDING','AUTH_TERMINAL_OPEN','AUTH_SESSION_UNCERTAIN','AUTH_TASK_ACTIVE'].includes(code)){this.stateUpdate({...this.current,generation:randomUUID(),status:'unknown',readiness:'unavailable',error:code});}
  }finally{
   if(this.active)this.active.challenge=undefined;
   if(this.session){try{await this.session.close();this.identity(command,null);}catch{status='unknown';code='PROCESS_UNKNOWN';this.stateUpdate({...this.current,status:'unknown',readiness:'unavailable',error:code});}this.session=undefined;}
   if(rollback&&status!=='succeeded'&&status!=='unknown'){
    try{await rollback();this.stateUpdate({...this.current,generation:randomUUID(),status:'unknown',readiness:'unchecked',error:code});}catch{status='unknown';code='PROCESS_UNKNOWN';}
   }
   if(status==='succeeded'&&command.transfer?.targets?.length){
    try{const cache=(this.options.cache??new CodexAuthCache()).read(),identity=transferIdentity(this.lastAccount);
     this.bundles=command.transfer.targets.map(target=>sealTransfer({groupId:command.transfer!.groupId,sourceAgentId:this.options.agentId!,targetAgentId:target.agentId,sourceOperationId:command.id,operationId:target.operationId,expiresAt:command.expiresAt},target.publicKey,cache,identity));
    }catch(error){status='failed';code=error instanceof AuthRpcError?error.code:'TRANSFER_FAILED';this.bundles=[];}
   }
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
 async stop():Promise<void>{this.stopping=true;this.active?.abort.abort();await this.work;this.bundles=[];this.receiver=undefined;while(this.recovering)await new Promise(resolve=>setTimeout(resolve,20));}
}
