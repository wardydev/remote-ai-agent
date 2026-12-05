import {randomUUID}from'node:crypto';
import type{IncomingMessage}from'node:http';
import type{Duplex}from'node:stream';
import {WebSocket,WebSocketServer}from'ws';
import{z}from'zod';
import type{TerminalFrame,TerminalRequest}from'@remote/protocol';
import type{MiniStore,MiniSession}from'./mini-store.js';
import type{MiniTokens}from'./mini-auth.js';

const authSchema=z.object({type:z.literal('auth'),token:z.string().min(20).max(128),sessionId:z.string().uuid()}).strict();
const inputSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('input'),sequence:z.number().int().positive(),data:z.string().min(1).max(4096)}).strict(),
 z.object({type:z.literal('resize'),cols:z.number().int().min(20).max(300),rows:z.number().int().min(5).max(150)}).strict(),
 z.object({type:z.literal('close')}).strict(),
]);
type Viewer={ws:WebSocket;session:MiniSession;token:string;sequence:number;lastPong:number};

/** Authenticated browser stream. Tokens stay in the first frame, never URLs/logs. */
export class MiniTerminal {
 private readonly wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
 private readonly viewers=new Map<string,Viewer>();
 private readonly timer:ReturnType<typeof setInterval>;
 constructor(private readonly store:MiniStore,private readonly tokens:MiniTokens,private readonly origins:Set<string>,private readonly actor:string,
  private readonly ready:()=>boolean,private readonly dispatch:(request:TerminalRequest)=>boolean){
  this.timer=setInterval(()=>{
   for(const[id,viewer]of this.viewers){
    if(!this.tokens.valid(viewer.token)||Date.now()-viewer.lastPong>45000){viewer.ws.close(4401,'Session expired');continue;}
    if(!this.ready()||!this.send(id,'keepalive')){viewer.ws.close(1012,'Agent disconnected');continue;}
    viewer.ws.ping();
   }
  },15000);this.timer.unref();
 }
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
     if(!this.ready()){ws.send(JSON.stringify({type:'error',code:'TERMINAL_AGENT_UPGRADE_OR_OFFLINE'}));ws.close(1012,'Agent unavailable');return;}
     clearTimeout(timeout);this.viewers.set(id,{ws,session,token:auth.data.token,sequence:0,lastPong:Date.now()});
     if(!this.send(id,'attach'))ws.close(1012,'Agent unavailable');
    }).catch(()=>ws.close(1011,'Session unavailable'));return;
   }
   if(!this.tokens.valid(viewer.token)){ws.close(4401,'Session expired');return;}
   const parsed=inputSchema.safeParse(value);if(!parsed.success){ws.close(1008,'Invalid terminal message');return;}
   const input=parsed.data;
   if(input.type==='input'){
    if(input.sequence!==viewer.sequence+1||Buffer.byteLength(input.data)>4096){ws.close(1008,'Invalid input sequence');return;}viewer.sequence=input.sequence;
   }
   const {type,...fields}=input;
   if(!this.send(id,type,fields))ws.close(1012,'Agent unavailable');
  });
  ws.on('close',()=>{clearTimeout(timeout);if(this.viewers.has(id))this.send(id,'detach');this.viewers.delete(id);});
 }
 private send(id:string,action:TerminalRequest['action'],extra:object={}):boolean{
  const viewer=this.viewers.get(id);if(!viewer)return false;
  const {type,...fields}=extra as Record<string,unknown>;
  return this.dispatch({...fields,connectionId:id,sessionId:viewer.session.id,projectId:viewer.session.projectId,actorId:this.actor,expiresAt:Date.now()+30000,action}as TerminalRequest);
 }
 frame(frame:TerminalFrame):void{
  const viewer=this.viewers.get(frame.connectionId);if(!viewer||viewer.session.id!==frame.sessionId)return;
  if(!this.tokens.valid(viewer.token)){viewer.ws.close(4401,'Session expired');return;}
  if(viewer.ws.readyState!==WebSocket.OPEN||viewer.ws.bufferedAmount>131072){viewer.ws.close(1013,'Terminal output backpressure');return;}
  viewer.ws.send(JSON.stringify(frame));
  if(frame.type==='state'&&['replaced','interrupted'].includes(frame.status))viewer.ws.close(4409,frame.status);
 }
 disconnect():void{for(const viewer of this.viewers.values())viewer.ws.close(1012,'Agent disconnected');}
 drain():void{for(const ws of this.wss.clients)ws.terminate();}
 async close():Promise<void>{clearInterval(this.timer);for(const ws of this.wss.clients)ws.terminate();await new Promise<void>(resolve=>this.wss.close(()=>resolve()));}
}
