import{describe,it,expect,vi,afterEach}from'vitest';
import{EventEmitter}from'node:events';
import{randomUUID}from'node:crypto';
import{MiniTerminal}from'../apps/controller/src/mini-terminal.js';
import{MiniTokens}from'../apps/controller/src/mini-auth.js';
import type{MiniStore}from'../apps/controller/src/mini-store.js';
const cleanup:Array<()=>Promise<void>>=[];afterEach(async()=>{await Promise.all(cleanup.splice(0).map(fn=>fn()));});
async function fixture(){
 const id=randomUUID(),tokens=new MiniTokens(),token=tokens.issue(),session=vi.fn(async(value:string)=>value===id?{id,projectId:'second',createdAt:0,updatedAt:0,cursor:0}:undefined),dispatch=vi.fn((_request:unknown)=>true);
 const bridge=new MiniTerminal({session}as unknown as MiniStore,tokens,new Set(['https://mini.test']),'123',()=>true,dispatch);cleanup.push(()=>bridge.close());
 const ws=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:vi.fn((_value:string,done?:()=>void)=>done?.()),ping:vi.fn(),close:vi.fn(function(this:any){this.readyState=3;this.emit('close');})});
 (bridge as any).connect(ws);const send=(value:unknown)=>ws.emit('message',Buffer.from(JSON.stringify(value)),false);
 return{id,tokens,token,session,dispatch,bridge,ws,send};
}
describe('terminal WebSocket authentication and binding',()=>{
 it('bounds unrendered history to 32 KiB, keeps input ACK fast, then resumes on paint ACK',async()=>{
  const f=await fixture();f.send({type:'auth',token:f.token,sessionId:f.id,flowControl:true});await vi.waitFor(()=>expect(f.dispatch).toHaveBeenCalledTimes(1));const connectionId=(f.dispatch.mock.calls[0]![0]as any).connectionId,data=Buffer.alloc(4096,65).toString('base64');
  const outputs=()=>f.ws.send.mock.calls.map(([value])=>JSON.parse(value)).filter(item=>item.type==='output');
  for(let i=0;i<32;i++)f.bridge.frame({connectionId,sessionId:f.id,type:'output',data});
  await vi.waitFor(()=>expect(outputs()).toHaveLength(8));expect(f.ws.close).not.toHaveBeenCalled();
  f.bridge.frame({connectionId,sessionId:f.id,type:'ack',sequence:1});await vi.waitFor(()=>expect(f.ws.send.mock.calls.some(([value])=>JSON.parse(value).type==='ack')).toBe(true));expect(outputs()).toHaveLength(8);
  for(let ack=8;ack<=32;ack+=8){f.send({type:'output.ack',sequence:ack});await vi.waitFor(()=>expect(outputs()).toHaveLength(Math.min(32,ack+8)));}
  expect(outputs().map(item=>item.sequence)).toEqual(Array.from({length:32},(_,i)=>i+1));expect(f.ws.close).not.toHaveBeenCalled();expect(f.session).toHaveBeenCalledTimes(1);
 });
 it('rejects output acknowledgements for data that was never sent',async()=>{
  const f=await fixture();f.send({type:'auth',token:f.token,sessionId:f.id,flowControl:true});await vi.waitFor(()=>expect(f.dispatch).toHaveBeenCalledTimes(1));f.send({type:'output.ack',sequence:99});expect(f.ws.close).toHaveBeenCalledWith(1008,'Invalid output acknowledgement');
 });
 it('authenticates once, binds the stored project/actor, and forwards input without per-key DB reads',async()=>{
  const f=await fixture();f.send({type:'auth',token:f.token,sessionId:f.id});await vi.waitFor(()=>expect(f.dispatch).toHaveBeenCalledTimes(1));
  expect(f.dispatch.mock.calls[0]![0]).toMatchObject({action:'attach',projectId:'second',actorId:'123',sessionId:f.id});
  f.send({type:'input',sequence:1,data:'echo Dad\r'});f.send({type:'resize',cols:80,rows:24});
  expect(f.session).toHaveBeenCalledTimes(1);expect(f.dispatch).toHaveBeenCalledTimes(3);
  f.ws.close();expect(f.dispatch.mock.calls.at(-1)![0]).toMatchObject({action:'detach'});
 });
 it('rejects spoofed workspace fields, replayed sequences and invalid browser tokens',async()=>{
  const f=await fixture();f.send({type:'auth',token:'invalid-browser-token',sessionId:f.id});expect(f.session).not.toHaveBeenCalled();expect(f.ws.close).toHaveBeenCalled();
  const second=await fixture();second.send({type:'auth',token:second.token,sessionId:second.id});await vi.waitFor(()=>expect(second.dispatch).toHaveBeenCalledTimes(1));second.send({type:'input',sequence:1,data:'safe'});second.send({type:'input',sequence:1,data:'REPLAY'});expect(second.dispatch.mock.calls.filter(args=>(args[0]as any).action==='input')).toHaveLength(1);
  const third=await fixture();third.send({type:'auth',token:third.token,sessionId:third.id});await vi.waitFor(()=>expect(third.dispatch).toHaveBeenCalledTimes(1));third.send({type:'input',sequence:1,data:'unsafe',projectId:'other'});expect(third.dispatch.mock.calls.some(args=>(args[0]as any).action==='input')).toBe(false);
 });
 it('rejects bad upgrade origins and never forwards a frame from another session',async()=>{
  const f=await fixture(),socket={end:vi.fn()};expect(f.bridge.upgrade({url:'/mini-api/terminal',headers:{origin:'https://evil.test'}}as any,socket as any,Buffer.alloc(0))).toBe(true);expect(socket.end).toHaveBeenCalledWith(expect.stringContaining('403'));
  f.send({type:'auth',token:f.token,sessionId:f.id});await vi.waitFor(()=>expect(f.dispatch).toHaveBeenCalledTimes(1));const connectionId=(f.dispatch.mock.calls[0]![0]as any).connectionId;
  f.bridge.frame({connectionId,sessionId:randomUUID(),type:'output',data:'aGk='});expect(f.ws.send).not.toHaveBeenCalled();
  f.tokens.revoke(f.token);f.bridge.frame({connectionId,sessionId:f.id,type:'output',data:'aGk='});expect(f.ws.close).toHaveBeenCalled();
 });
});
