import {randomUUID}from'node:crypto';
import type{IncomingMessage}from'node:http';
import type{Duplex}from'node:stream';
import {WebSocket,WebSocketServer}from'ws';
import{z}from'zod';
import{StreamSender,type TerminalFrame,type TerminalRequest}from'@remote/protocol';
import type{MiniStore,MiniSession}from'./mini-store.js';
import type{MiniTokens}from'./mini-auth.js';

const authSchema=z.object({type:z.literal('auth'),token:z.string().min(20).max(128),sessionId:z.string().uuid(),flowControl:z.boolean().optional()}).strict();
const inputSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('input'),sequence:z.number().int().positive(),data:z.string().min(1).max(4096)}).strict(),
 z.object({type:z.literal('resize'),cols:z.number().int().min(20).max(300),rows:z.number().int().min(5).max(150)}).strict(),
 z.object({type:z.literal('close')}).strict(),
 z.object({type:z.literal('output.ack'),sequence:z.number().int().positive()}).strict(),
]);
type Viewer={ws:WebSocket;session:MiniSession;token:string;sequence:number;lastPong:number;sender:StreamSender;flowControl:boolean;outputSequence:number;outputSent:number;outputAck:number;inflight:Map<number,number>;inflightBytes:number;renderTimer?:ReturnType<typeof setTimeout>};

/** Authenticated browser stream. Tokens stay in the first frame, never URLs/logs. */
export class MiniTerminal {
 private readonly wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
 private readonly viewers=new Map<string,Viewer>();
 private readonly timer:ReturnType<typeof setInterval>;
 constructor(private readonly store:MiniStore,private readonly tokens:MiniTokens,private readonly origins:Set<string>,private readonly actor:string,
  private readonly ready:(agentId?:string)=>boolean,private readonly dispatch:(request:TerminalRequest,agentId?:string)=>boolean,private readonly diagnostic:(event:Record<string,unknown>)=>void=()=>{},private readonly defaultAgentId?:string){
  this.timer=setInterval(()=>{
   for(const[id,viewer]of this.viewers){
    if(!this.tokens.valid(viewer.token)||Date.now()-viewer.lastPong>45000){viewer.ws.close(4401,'Session expired');continue;}
    if(!this.ready(viewer.session.agentId)||!this.send(id,'keepalive')){viewer.ws.close(1012,'Agent disconnected');continue;}
    viewer.ws.ping();
   }
  },15000);this.timer.unref();
 }
 removeSession(sessionId:string):void{for(const[id,viewer]of this.viewers)if(viewer.session.id===sessionId){try{viewer.ws.send(JSON.stringify({type:'state',status:'closed',sessionId}));}catch{/* Socket already closed. */}viewer.ws.close(1000,'Session deleted');this.viewers.delete(id);}}
 upgrade(request:IncomingMessage,socket:Duplex,head:Buffer):boolean{
  if(request.url?.split('?')[0]!=='/mini-api/terminal')return false;
  if(request.url!=='/mini-api/terminal'||!request.headers.origin||!this.origins.has(request.headers.origin)||this.wss.clients.size>=16){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');return true;}
  this.wss.handleUpgrade(request,socket,head,ws=>this.connect(ws));return true;
 }
 private connect(ws:WebSocket):void{
  const id=randomUUID();let authenticating=false;
  const timeout=setTimeout(()=>ws.close(4401,'Authentication required'),5000);timeout.unref();
  ws.on('error',()=>{});
  ws.on('pong',()=>{const viewer=this.viewers.get(id);if(viewer)viewer.lastPong=Date.now();});
  ws.on('message',(bytes,binary)=>{
   let value:unknown;try{value=binary?undefined:JSON.parse(bytes.toString());}catch{ws.close(1008,'Invalid frame');return;}
   const viewer=this.viewers.get(id);
   if(!viewer){
    const auth=authSchema.safeParse(value);
    if(authenticating||!auth.success||!this.tokens.valid(auth.data.token)){ws.close(4401,'Invalid authentication');return;}
    authenticating=true;
    void this.store.session(auth.data.sessionId).then(session=>{
     if(ws.readyState!==WebSocket.OPEN)return;
     if(!session||!this.tokens.valid(auth.data.token)){ws.close(4403,'Unknown session');return;}
     if(!this.ready(session.agentId)){ws.send(JSON.stringify({type:'error',code:'TERMINAL_AGENT_UPGRADE_OR_OFFLINE'}));ws.close(1012,'Agent unavailable');return;}
     clearTimeout(timeout);
     const sender=new StreamSender(()=>ws,fault=>{
       const viewer=this.viewers.get(id);const code=fault.reason==='QUEUE_FULL'?'TERMINAL_OUTPUT_QUEUE_FULL':fault.reason==='SEND_STALLED'&&viewer?.flowControl&&viewer.inflightBytes>0&&ws.bufferedAmount<65536?'TERMINAL_RENDER_ACK_TIMEOUT':'TERMINAL_BROWSER_'+fault.reason;
       this.diagnostic({stage:'TERMINAL_BROWSER_OUTPUT',code,queuedBytes:fault.queuedBytes,bufferedBytes:fault.bufferedBytes,sessionId:session.id});
       try{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'error',code}));}catch{/* Already disconnected. */}ws.close(1013,code);
     });
     this.viewers.set(id,{ws,session,token:auth.data.token,sequence:0,lastPong:Date.now(),sender,flowControl:auth.data.flowControl===true,outputSequence:0,outputSent:0,outputAck:0,inflight:new Map(),inflightBytes:0});
     if(!this.send(id,'attach'))ws.close(1012,'Agent unavailable');
    }).catch(()=>ws.close(1011,'Session unavailable'));return;
   }
   if(!this.tokens.valid(viewer.token)){ws.close(4401,'Session expired');return;}
   const parsed=inputSchema.safeParse(value);if(!parsed.success){ws.close(1008,'Invalid terminal message');return;}
   const input=parsed.data;
   if(input.type==='output.ack'){
    if(!viewer.flowControl||input.sequence>viewer.outputSent||input.sequence<viewer.outputAck){ws.close(1008,'Invalid output acknowledgement');return;}
    const progressed=input.sequence>viewer.outputAck;viewer.outputAck=input.sequence;for(const [sequence,bytes]of viewer.inflight)if(sequence<=input.sequence){viewer.inflightBytes-=bytes;viewer.inflight.delete(sequence);}if(progressed)this.armRenderDeadline(id,viewer);viewer.sender.resume();return;
   }
   if(input.type==='input'){
    if(input.sequence!==viewer.sequence+1||Buffer.byteLength(input.data)>4096){ws.close(1008,'Invalid input sequence');return;}viewer.sequence=input.sequence;
   }
   const {type,...fields}=input;
   if(!this.send(id,type,fields))ws.close(1012,'Agent unavailable');
  });
  ws.on('close',()=>{clearTimeout(timeout);clearTimeout(this.viewers.get(id)?.renderTimer);this.viewers.get(id)?.sender.stop();if(this.viewers.has(id))this.send(id,'detach');this.viewers.delete(id);});
 }
 private send(id:string,action:TerminalRequest['action'],extra:object={}):boolean{
  const viewer=this.viewers.get(id);if(!viewer)return false;
  const {type,...fields}=extra as Record<string,unknown>;
  return this.dispatch({...fields,connectionId:id,sessionId:viewer.session.id,projectId:viewer.session.projectId,actorId:this.actor,expiresAt:Date.now()+30000,action}as TerminalRequest,viewer.session.agentId);
 }
 frame(frame:TerminalFrame,agentId?:string):void{
  const viewer=this.viewers.get(frame.connectionId);if(!viewer||viewer.session.id!==frame.sessionId||(agentId&&(viewer.session.agentId??this.defaultAgentId)&&(viewer.session.agentId??this.defaultAgentId)!==agentId))return;
  if(!this.tokens.valid(viewer.token)){viewer.ws.close(4401,'Session expired');return;}
  if(viewer.ws.readyState!==WebSocket.OPEN)return;
  const output=frame.type==='output'&&viewer.flowControl,bytes=frame.type==='output'?Buffer.from(frame.data,'base64').length:0,sequence=output?++viewer.outputSequence:0;
  const value=output?{...frame,sequence}:frame.type==='state'&&frame.status==='ready'&&viewer.flowControl?{...frame,readyAfter:viewer.outputSequence}:frame;
  viewer.sender.enqueue(value,{urgent:frame.type==='ack',permit:output?()=>viewer.inflightBytes+bytes<=32768:undefined,onWrite:()=>{
    if(output){const first=viewer.inflight.size===0;viewer.outputSent=sequence;viewer.inflight.set(sequence,bytes);viewer.inflightBytes+=bytes;if(first)this.armRenderDeadline(frame.connectionId,viewer);}
  }});
  if(frame.type==='state'&&['replaced','interrupted'].includes(frame.status))viewer.ws.close(4409,frame.status);
 }
 private armRenderDeadline(id:string,viewer:Viewer):void{
  clearTimeout(viewer.renderTimer);viewer.renderTimer=undefined;if(!viewer.inflight.size)return;
  viewer.renderTimer=setTimeout(()=>{
    if(this.viewers.get(id)!==viewer||!viewer.inflight.size)return;
    this.diagnostic({stage:'TERMINAL_RENDER',code:'TERMINAL_RENDER_ACK_TIMEOUT',sessionId:viewer.session.id,inflightBytes:viewer.inflightBytes});
    try{if(viewer.ws.readyState===WebSocket.OPEN)viewer.ws.send(JSON.stringify({type:'error',code:'TERMINAL_RENDER_ACK_TIMEOUT'}));}catch{/* Already disconnected. */}viewer.ws.close(1013,'Render acknowledgement timeout');
  },15000);viewer.renderTimer.unref?.();
 }
 disconnect(agentId?:string):void{for(const viewer of this.viewers.values())if(!agentId||(viewer.session.agentId??this.defaultAgentId)===agentId)viewer.ws.close(1012,'Agent disconnected');}
 drain():void{for(const ws of this.wss.clients)ws.terminate();}
 async close():Promise<void>{clearInterval(this.timer);for(const viewer of this.viewers.values()){clearTimeout(viewer.renderTimer);viewer.sender.stop();}for(const ws of this.wss.clients)ws.terminate();await new Promise<void>(resolve=>this.wss.close(()=>resolve()));}
}
