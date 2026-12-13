import { randomUUID } from 'node:crypto';
import { authTerminal,codexAuthActionSchema,type CodexAuthChallenge,type CodexAuthProgress,type CodexAuthState,type CodexAuthCommand } from '@remote/protocol';
import type { AuthStore } from './codex-auth-store.js';
import type { AgentRegistry } from './agents.js';
import type { UsageService } from './usage.js';
export class CodexAuthService{
 groupGuard?:()=>Promise<boolean>;
 private challenge?:CodexAuthChallenge;private ticking=false;private closed=false;private syncedAt=0;
 constructor(readonly store:AuthStore,private readonly agents:AgentRegistry,readonly agentId:string,readonly actorId:string,private readonly send:(id:string,message:object)=>boolean,private readonly usage:UsageService){}
 available():boolean{return !!this.agents.list().find(agent=>agent.id===this.agentId&&agent.online&&agent.capabilities?.includes('codex.auth'));}
 private async gate(){const current=await this.store.state(this.agentId);this.usage.authGate(this.agentId,!!current.activeOperationId,current.state?.generation);if(!current.activeOperationId)this.challenge=undefined;}
 async view(withChallenge=false){const current=await this.store.state(this.agentId);const operations=await this.store.operations(this.agentId,this.actorId);const active=operations.find(value=>value.command.id===current.activeOperationId);
  const agent=this.agents.list().find(value=>value.id===this.agentId);const available=this.available();const challenge=this.challenge;
  return {agentId:this.agentId,enabled:true,available,agentOnline:!!agent?.online,agentSupported:!!agent?.capabilities?.includes('codex.auth'),busy:!!current.activeOperationId,state:current.state??null,operations,
   stale:!agent?.online||!current.state||current.state.status==='unknown'||Date.now()-Date.parse(current.state.checkedAt)>300000,
   ...(withChallenge&&available&&active?.status==='waiting_user'&&challenge?.operationId===active.command.id&&challenge.generation===current.state?.generation&&Date.parse(challenge.expiresAt)>Date.now()?{challenge}:{})};
 }
 async request(id:string,action:string,confirmed=false,context?:Pick<CodexAuthCommand,'transfer'|'expiresAt'>){if(this.closed||!this.available())throw new Error('CODEX_AUTH_UNAVAILABLE');const parsed=codexAuthActionSchema.parse(action);
  if(['switch','logout','share','receive'].includes(parsed)&&!confirmed)throw new Error('CONFIRMATION_REQUIRED');
  if(!context&&this.groupGuard&&await this.groupGuard())throw new Error('CODEX_BUSY');
  const record=await this.store.create(this.agentId,{id,actorId:this.actorId,action:parsed,...(context?.transfer?{transfer:context.transfer}:{}),expiresAt:context?.expiresAt??new Date(Date.now()+(['connect','switch'].includes(parsed)?600000:90000)).toISOString()});
  if(!authTerminal(record.status))this.usage.authGate(this.agentId,true);return record;
 }
 async progress(event:CodexAuthProgress):Promise<boolean>{if(event.command.actorId!==this.actorId)return false;const accepted=await this.store.progress(this.agentId,event);if(accepted){if(authTerminal(event.status)||event.status==='unknown')this.challenge=undefined;await this.gate();}return accepted;}
 async snapshot(state:CodexAuthState,notFound:string[],observedAt:number){await this.store.snapshot(this.agentId,state,notFound,observedAt);await this.gate();}
 async acceptChallenge(challenge:CodexAuthChallenge):Promise<void>{if(challenge.actorId!==this.actorId||!this.available())return;
  const operation=await this.store.get(this.agentId,this.actorId,challenge.operationId);const current=await this.store.state(this.agentId);
  if(operation?.status==='waiting_user'&&!operation.cancelRequested&&operation.command.expiresAt===challenge.expiresAt&&current.state?.generation===challenge.generation&&Date.parse(challenge.expiresAt)>Date.now())this.challenge={...challenge};
 }
 async cancel(id:string){this.challenge=undefined;return this.store.cancel(this.agentId,this.actorId,id);}
 disconnect():void{this.challenge=undefined;this.syncedAt=0;}
 async tick():Promise<void>{if(this.closed||this.ticking||!this.available())return;this.ticking=true;
  try{
   const command=await this.store.claim(this.agentId,this.actorId);
   if(command){if(!this.send(this.agentId,this.message('codex.auth.command',command)))await this.store.deliveryUnknown(this.agentId,command.id);}
   const current=await this.store.state(this.agentId);const active=current.activeOperationId?await this.store.get(this.agentId,this.actorId,current.activeOperationId):undefined;
   if(active?.cancelRequested)this.send(this.agentId,this.message('codex.auth.cancel',{operationId:active.command.id,actorId:this.actorId}));
   if(Date.now()-this.syncedAt>5000){this.syncedAt=Date.now();this.send(this.agentId,this.message('codex.auth.sync',{actorId:this.actorId,operationIds:current.activeOperationId?[current.activeOperationId]:[]}));}
   await this.gate();
  }finally{this.ticking=false;}
 }
 private message(type:string,payload:object){return {version:1,messageId:randomUUID(),agentId:this.agentId,timestamp:new Date().toISOString(),type,payload};}
 async close():Promise<void>{this.closed=true;this.challenge=undefined;while(this.ticking)await new Promise(resolve=>setTimeout(resolve,20));}
}
