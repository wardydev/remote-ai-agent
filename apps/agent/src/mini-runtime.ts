import {randomUUID} from 'node:crypto';
import type {MiniCommand,MiniPacket,MiniReject,TerminalRequest,TerminalFrame} from '@remote/protocol';
import type {ExecutionLedger,ProcessIdentity} from './ledger.js';
import type {ScriptRegistry} from './script-registry.js';
import {NativeTerminal,type TerminalProcess} from './native-terminal.js';
import {NativeProcessInspector,sameProcess,descendants} from './processes.js';

type Session={id:string;projectId:string;cwd:string;actorId:string;threadId?:string;process?:ProcessIdentity;sequence:number;outbox:MiniPacket[];status:string;commands:Record<string,number>;deliveryHold?:MiniReject};
type Deleted={actorId:string;projectId:string;sequence:number;outbox:MiniPacket[]};
type Live={pty:TerminalProcess;terminal:boolean;uncertain?:boolean;terminalHistory:Buffer;realtime?:boolean};
type TerminalMessage<T=TerminalFrame>=T extends TerminalFrame?Omit<T,'connectionId'|'sessionId'>:never;
class WorkspaceBusy extends Error{constructor(readonly blockers:Array<{sessionId:string;projectId:string;status:string}>){super('WORKSPACE_IN_USE');}}
export class MiniRuntime{
 private readonly sessions=new Map<string,Session>();private readonly live=new Map<string,Live>();private readonly processing=new Set<string>();private readonly attaching=new Set<string>();
 private readonly viewers=new Map<string,{request:TerminalRequest;sequence:number;expires:number;queue:Promise<void>;bytes:number}>();
 private readonly deleted:Record<string,Deleted>;
 private stopped=false;private authParking=false;maxLiveSessions=4;terminalSink?:(frame:TerminalFrame)=>void;
 constructor(private readonly registry:ScriptRegistry,private readonly ledger:Pick<ExecutionLedger,'workflow'>&Partial<Pick<ExecutionLedger,'deleteWorkflow'|'transaction'>>,
  private readonly terminalEnabled=false,private readonly authReady:()=>boolean=()=>true,
  private readonly factory:(cwd:string)=>TerminalProcess=cwd=>new NativeTerminal(cwd)){
  this.deleted=this.ledger.workflow('mini:deleted')??{};
  for(const id of this.ledger.workflow('mini:index')??[]){const session=this.ledger.workflow('mini:'+id) as Session|undefined;if(session){this.sessions.set(id,session);if(!['closed','archived'].includes(session.status)){session.status='interrupted';this.emit(session,'state',{status:'interrupted',reason:'AGENT_RESTART_NO_REPLAY'});}}}
 }
 dropTerminalViewer(connectionId:string){for(const[id,viewer]of this.viewers)if(viewer.request.connectionId===connectionId)this.viewers.delete(id);}
 disconnectTerminals(){this.viewers.clear();}
 busy(){return this.live.size>0||this.processing.size>0;}
 async parkForAuth(){
  if(this.authParking||this.processing.size||this.attaching.size)throw new Error('AUTH_SESSION_ACTIVE');
  for(const live of this.live.values()){if(live.uncertain)throw new Error('AUTH_SESSION_UNCERTAIN');if(live.terminal)throw new Error('AUTH_TERMINAL_OPEN');}
  // Interrupted terminal trees must be reconciled before credentials can change.
  this.authParking=true;try{for(const session of this.sessions.values()){if(this.live.has(session.id))await this.closeSession(session);else await this.recoverProcess(session);}}finally{this.authParking=false;}
 }
 private save(session:Session){this.ledger.workflow('mini:'+session.id,session);}
 private emit(session:Session,kind:string,data:unknown){
  if(this.stopped)return;const bytes=Buffer.from(JSON.stringify({kind,data}));if(bytes.length>1048576)throw new Error('EVENT_TOO_LARGE');
  if(session.outbox.reduce((n,p)=>n+p.body.length,0)+bytes.length*1.4>16777216)throw new Error('EVENT_BACKPRESSURE');
  const eventId=randomUUID(),parts=Math.max(1,Math.ceil(bytes.length/4096));for(let part=0;part<parts;part++)session.outbox.push({sessionId:session.id,sequence:++session.sequence,eventId,part,parts,body:bytes.subarray(part*4096,(part+1)*4096).toString('base64')});this.save(session);
 }
 packets(){for(const[id,viewer]of this.viewers)if(viewer.expires<Date.now())this.viewers.delete(id);return [...this.sessions.values()].filter(s=>!s.deliveryHold).flatMap(s=>s.outbox.slice(0,32)).concat(Object.values(this.deleted).flatMap(s=>s.outbox)).slice(0,64);}
  async terminal(request:TerminalRequest):Promise<void>{
    const session=this.sessions.get(request.sessionId),send=(frame:TerminalMessage)=>this.terminalSink?.({...frame,connectionId:request.connectionId,sessionId:request.sessionId}as TerminalFrame);
    if(this.stopped||request.expiresAt<Date.now()||request.expiresAt>Date.now()+60000||!session||session.actorId!==request.actorId||session.projectId!==request.projectId){send({type:'error',code:'TERMINAL_BINDING_DENIED'});return;}
    let ownsAttach=false;
    try{
      if(this.authParking)throw new Error('CODEX_AUTH_BUSY_OR_UNVERIFIED');
      if(!this.terminalEnabled)throw new Error('TERMINAL_DISABLED');
      if(request.action==='attach'){
        if(this.processing.has(session.id)||this.attaching.has(session.id))throw new Error('SESSION_BUSY');
        this.attaching.add(session.id);ownsAttach=true;
        const previous=this.viewers.get(session.id);
        if(previous&&previous.request.connectionId!==request.connectionId)this.terminalSink?.({connectionId:previous.request.connectionId,sessionId:session.id,type:'state',status:'replaced'});
        let live=this.live.get(session.id);if(live&&!live.terminal){await this.closeSession(session);live=undefined;}live??=await this.openTerminal(session);
        if(live.uncertain)throw new Error('SESSION_RECOVERY_REQUIRED');
        const reattach=live.terminal;live.realtime=true;

        this.viewers.set(session.id,{request,sequence:0,expires:Date.now()+45000,queue:Promise.resolve(),bytes:0});live.realtime=true;
        send({type:'state',status:reattach?'replaying':'ready',cwd:session.cwd,reset:true});
        const history=live.terminalHistory??Buffer.alloc(0);for(let offset=0;offset<history.length;offset+=4096)send({type:'output',data:history.subarray(offset,offset+4096).toString('base64')});if(reattach)send({type:'state',status:'ready',cwd:session.cwd});return;
      }
      if(request.action==='detach'){this.dropTerminalViewer(request.connectionId);return;}
      const viewer=this.viewers.get(session.id);
      if(!viewer||viewer.request.connectionId!==request.connectionId||viewer.expires<Date.now())throw new Error('TERMINAL_CHANNEL_EXPIRED');
      viewer.expires=Date.now()+45000;
      if(request.action==='keepalive')return;
      const live=this.live.get(session.id);if(!live?.terminal)throw new Error('TERMINAL_NOT_OPEN');
      if(request.action==='input'){
        if(request.sequence!==viewer.sequence+1||Buffer.byteLength(request.data)>4096)throw new Error('TERMINAL_SEQUENCE_MISMATCH');
        viewer.sequence=request.sequence;viewer.bytes+=Buffer.byteLength(request.data);if(viewer.bytes>65536)throw new Error('TERMINAL_INPUT_QUEUE_FULL');
        viewer.queue=viewer.queue.then(async()=>{
          if(this.viewers.get(session.id)!==viewer||viewer.expires<Date.now())throw new Error('TERMINAL_CHANNEL_EXPIRED');
          live.pty.write(request.data);send({type:'ack',sequence:request.sequence});
        }).catch(()=>{if(this.viewers.get(session.id)===viewer)this.viewers.delete(session.id);send({type:'error',code:'TERMINAL_INPUT_UNCONFIRMED'});}).finally(()=>{viewer.bytes-=Buffer.byteLength(request.data);});
        return;
      }
      if(request.action==='resize')live.pty.resize(request.cols,request.rows);
      if(request.action==='close'){await this.perform(session,{...request,id:randomUUID(),action:'terminal.close'}as MiniCommand);this.viewers.delete(session.id);send({type:'state',status:'closed'});}
    }catch(error){const code=error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'TERMINAL_UNAVAILABLE';if(error instanceof WorkspaceBusy)this.emit(session,'error',{code,blockers:error.blockers});send({type:'error',code});}
    finally{if(ownsAttach)this.attaching.delete(session.id);}
  }

 rejectDelivery(rejection:MiniReject){const session=this.sessions.get(rejection.sessionId);if(!session||session.deliveryHold||!session.outbox.some(p=>p.sequence===rejection.sequence))return false;session.deliveryHold={...rejection};this.save(session);return true;}
 ack(id:string,sequence:number){if(this.deleted[id]&&sequence===this.deleted[id].sequence){this.deleted[id].outbox=[];this.ledger.workflow('mini:deleted',this.deleted);return;}const session=this.sessions.get(id);if(session&&sequence<=session.sequence){session.outbox=session.outbox.filter(p=>p.sequence>sequence);this.save(session);}}
 async execute(command:MiniCommand){
  if(this.stopped||command.expiresAt<Date.now()||command.expiresAt>Date.now()+300000)return;
  if(this.deleted[command.sessionId])return;
  let session=this.sessions.get(command.sessionId);if(session&&(session.actorId!==command.actorId||session.projectId!==command.projectId))return;
  if(!session){if(command.action!=='open'||[...this.sessions.values()].filter(s=>s.status!=='archived').length>=80||this.sessions.size>=500)return;const project=this.registry.project(command.projectId);if(!project)return;
   session={id:command.sessionId,projectId:command.projectId,cwd:project.path,actorId:command.actorId,sequence:0,outbox:[],status:'new',commands:{}};this.sessions.set(session.id,session);this.save(session);this.ledger.workflow('mini:index',[...this.sessions.keys()]);}
  if(session.commands[command.id])return;
  if(session.deliveryHold&&command.action==='open')session.deliveryHold=undefined;
  session.commands=Object.fromEntries(Object.entries(session.commands).filter(([,expiry])=>expiry>Date.now()));if(Object.keys(session.commands).length>=2000)return;
  session.commands[command.id]=command.expiresAt;this.save(session);
  if(this.processing.has(session.id)){this.emit(session,'error',{code:'SESSION_BUSY',commandId:command.id});return;}this.processing.add(session.id);
  try{if(this.authParking)throw new Error('CODEX_AUTH_BUSY_OR_UNVERIFIED');await this.perform(session,command);if(command.action==='delete')return;this.emit(session,'command',{id:command.id,status:'accepted',action:command.action});}
  catch(error){const code=error instanceof Error&&/^[A-Z0-9_]{1,80}$/.test(error.message)?error.message:'REMOTE_OPERATION_FAILED';this.emit(session,'error',{code,commandId:command.id,...(error instanceof WorkspaceBusy?{blockers:error.blockers}:{})});}
  finally{this.processing.delete(session.id);}
 }
 private async recoverProcess(session:Session){
  if(!session.process)return;const inspector=new NativeProcessInspector(),list=await inspector.list();
  if(list.some(p=>sameProcess(p,session.process!)))await inspector.stopTree(session.process,descendants(session.process,list));
  // Same PID/birth with changed executable is still uncertain, never silently clear.
  else if(list.some(p=>p.pid===session.process!.pid&&p.createdAt===session.process!.createdAt))throw new Error('SESSION_RECOVERY_REQUIRED');
  session.process=undefined;this.save(session);
 }
 private async openTerminal(session:Session):Promise<Live>{
  if(!this.terminalEnabled)throw new Error('TERMINAL_DISABLED');
  if(this.authParking||!this.authReady())throw new Error('CODEX_AUTH_BUSY_OR_UNVERIFIED');
  const existing=this.live.get(session.id);if(existing){if(existing.uncertain)throw new Error('SESSION_RECOVERY_REQUIRED');return existing;}
  const blockers=[...this.live].filter(([id])=>id!==session.id&&this.sessions.get(id)?.cwd===session.cwd).map(([id,value])=>({sessionId:id,projectId:this.sessions.get(id)!.projectId,status:value.uncertain?'uncertain':'terminal_open'}));
  for(const id of this.processing)if(id!==session.id&&this.sessions.get(id)?.cwd===session.cwd&&!blockers.some(b=>b.sessionId===id))blockers.push({sessionId:id,projectId:this.sessions.get(id)!.projectId,status:'preparing'});
  if(blockers.length)throw new WorkspaceBusy(blockers);if(this.live.size>=this.maxLiveSessions)throw new Error('SESSION_LIMIT');
  if(this.registry.project(session.projectId)?.path!==session.cwd)throw new Error('WORKSPACE_CHANGED');
  await this.recoverProcess(session);
  const pty=this.factory(session.cwd),live:Live={pty,terminal:true,terminalHistory:Buffer.alloc(0)};this.live.set(session.id,live);
  try{await pty.start(data=>{
   live.terminalHistory=Buffer.concat([live.terminalHistory,data]).subarray(-131072);const viewer=this.viewers.get(session.id);
   if(viewer&&viewer.expires>Date.now())for(let offset=0;offset<data.length;offset+=4096)this.terminalSink?.({connectionId:viewer.request.connectionId,sessionId:session.id,type:'output',data:data.subarray(offset,offset+4096).toString('base64')});
  },()=>{
   live.terminal=false;const viewer=this.viewers.get(session.id);if(viewer)this.terminalSink?.({connectionId:viewer.request.connectionId,sessionId:session.id,type:'state',status:'closed'});this.viewers.delete(session.id);
   // Retain the owned identity until close/recovery verifies descendants stopped.
   session.status='exited';try{this.emit(session,'state',{status:'exited'});}catch{/* Persistent stop is reported by the Agent. */}
  },identity=>{session.process=identity;this.save(session);});
   session.status='terminal_ready';this.emit(session,'state',{status:'terminal_ready',cwd:session.cwd});return live;
  }catch(error){try{await pty.close();this.live.delete(session.id);session.process=undefined;this.save(session);}catch{live.uncertain=true;throw new Error('SESSION_RECOVERY_REQUIRED');}throw error;}
 }
 private async closeSession(session:Session){
  const viewer=this.viewers.get(session.id);this.viewers.delete(session.id);
  const live=this.live.get(session.id);if(live){live.uncertain=true;try{await live.pty.close();}catch{live.uncertain=true;throw new Error('SESSION_RECOVERY_REQUIRED');}this.live.delete(session.id);session.process=undefined;}
  else await this.recoverProcess(session);
  if(viewer)this.terminalSink?.({connectionId:viewer.request.connectionId,sessionId:session.id,type:'state',status:'closed'});this.viewers.delete(session.id);session.status='closed';this.save(session);
 }
 private async perform(session:Session,command:MiniCommand){
  if(command.action==='open'){if(command.surface==='chat')throw new Error('AI_CHAT_REMOVED');const live=await this.openTerminal(session);if(!live.terminal){await this.closeSession(session);await this.openTerminal(session);}return;}
  if(command.action==='delete'){
   await this.closeSession(session);
   const sequence=session.sequence+1,eventId=randomUUID(),packet:MiniPacket={sessionId:session.id,sequence,eventId,part:0,parts:1,body:Buffer.from(JSON.stringify({kind:'command',data:{id:command.id,status:'accepted',action:'delete'}})).toString('base64')};
   const deleted={...this.deleted,[session.id]:{actorId:session.actorId,projectId:session.projectId,sequence,outbox:[packet]}};
   const purge=()=>{this.ledger.workflow('mini:deleted',deleted);this.ledger.workflow('mini:index',[...this.sessions.keys()].filter(id=>id!==session.id));if(this.ledger.deleteWorkflow)this.ledger.deleteWorkflow('mini:'+session.id);else this.ledger.workflow('mini:'+session.id,null);};
   if(this.ledger.transaction)this.ledger.transaction(purge);else purge();Object.assign(this.deleted,deleted);this.sessions.delete(session.id);return;
  }
  if(command.action==='close'||command.action==='archive'||command.action==='terminal.close'){
   await this.closeSession(session);if(command.action==='archive')session.status='archived';this.emit(session,'state',{status:session.status});this.emit(session,'terminal.state',{status:'closed'});return;
  }
  // Old clients cannot invoke the retired AI Chat / Git approval runner.
  throw new Error('AI_CHAT_REMOVED');
 }
 async close(){if(this.stopped)return;for(const session of this.sessions.values()){try{await this.closeSession(session);}catch{/* Keep owned identity for verified recovery on the next start. */}}this.stopped=true;this.viewers.clear();}
}
