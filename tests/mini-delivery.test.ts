import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {WebSocket} from 'ws';
import {controllerEventSchema} from '../packages/protocol/src/index.js';
import {createController} from '../apps/controller/src/server.js';
import {controllerConfigSchema} from '../apps/controller/src/config.js';
import type {MiniStore} from '../apps/controller/src/mini-store.js';
import type {TaskStore} from '../apps/controller/src/task-store.js';
const cleanup:Array<()=>Promise<unknown>|void>=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
const token='a'.repeat(64),agentId='rdp-01';
async function fixture(code:'UNKNOWN_SESSION'|'WORKSPACE_MISMATCH'|'ECONNREFUSED',modern=true){
 const bad=randomUUID(),good=randomUUID(),accepted=vi.fn(async()=>1);
 const store={session:vi.fn(async(id:string)=>{if(id===bad){await new Promise(resolve=>setTimeout(resolve,40));if(code==='ECONNREFUSED')throw Object.assign(new Error('private SQL'),{code});if(code==='UNKNOWN_SESSION')return undefined;return{id:bad,agentId:'vps-01'};}return{id:good,agentId,projectId:'demo',cursor:0};}),packet:accepted,event:async()=>[]}as unknown as MiniStore;
 const tasks={recover:async()=>{},claim:async()=>undefined,uncertain:async()=>[]}as unknown as TaskStore;
 const config=controllerConfigSchema.parse({AGENT_ID:agentId,AGENT_TOKEN:token,LOG_LEVEL:'silent',TASKS_ENABLED:'true',MINI_APP_ENABLED:'true',MINI_APP_DATA_KEY:'ab'.repeat(32),MINI_APP_DATA_DIR:'/tmp/mini-delivery-fixture',TELEGRAM_OWNER_ID:'123',TELEGRAM_BOT_TOKEN:'12345:test',MINI_APP_URL:'https://mini.example.test/mini-app'});
 const controller=createController(config,tasks,store);cleanup.push(()=>controller.app.close());const address=await controller.app.listen({host:'127.0.0.1',port:0});
 const ws=new WebSocket(address.replace('http:','ws:')+'/agent',{headers:{authorization:'Bearer '+token,'x-agent-id':agentId}});cleanup.push(()=>ws.terminate());const messages:any[]=[];ws.on('message',data=>messages.push(JSON.parse(data.toString())));await once(ws,'open');
 const send=(type:string,payload:unknown)=>ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId,timestamp:new Date().toISOString(),type,payload}));
 send('agent.register',{agentVersion:'0.1.0',metrics:{hostname:'test',platform:'win32',release:'test',uptimeSeconds:0,totalMemoryBytes:1,freeMemoryBytes:1},capabilities:['mini.remote',...(modern?['mini.delivery-recovery']:[])]});await vi.waitFor(()=>expect(messages.some(m=>m.type==='agent.registered')).toBe(true));
 const packet=(sessionId:string)=>({sessionId,sequence:1,eventId:randomUUID(),part:0,parts:1,body:'e30='});
 return{ws,send,messages,bad,good,accepted,packet,store};
}
describe('Mini App delivery over real Controller WebSocket',()=>{
 it.each(['UNKNOWN_SESSION','WORKSPACE_MISMATCH']as const)('quarantines %s without ACK, duplicate backlog or disconnecting healthy delivery',async code=>{
  const f=await fixture(code),bad=f.packet(f.bad);for(let i=0;i<400;i++)f.send('mini.packet',bad);f.send('mini.packet',f.packet(f.good));
  await vi.waitFor(()=>expect(f.messages.some(m=>m.type==='mini.ack'&&m.payload.sessionId===f.good)).toBe(true));
  const reject=f.messages.find(m=>m.type==='mini.reject');expect(reject?.payload).toEqual({sessionId:f.bad,sequence:1,code});expect(controllerEventSchema.safeParse(reject).success).toBe(true);
  expect(f.messages.some(m=>m.type==='mini.ack'&&m.payload.sessionId===f.bad)).toBe(false);expect(f.accepted).toHaveBeenCalledOnce();expect(f.ws.readyState).toBe(WebSocket.OPEN);
  expect((f.store.session as any).mock.calls.filter(([id]:string[])=>id===f.bad)).toHaveLength(1);
 });
 it('keeps database outages retryable and never quarantines them as missing history',async()=>{
  const f=await fixture('ECONNREFUSED');f.send('mini.packet',f.packet(f.bad));f.send('mini.packet',f.packet(f.good));await vi.waitFor(()=>expect(f.messages.some(m=>m.type==='mini.ack')).toBe(true));expect(f.messages.some(m=>m.type==='mini.reject')).toBe(false);expect(JSON.stringify(f.messages)).not.toContain('private SQL');expect(f.ws.readyState).toBe(WebSocket.OPEN);
 });
 it('does not send an unsupported event to older Agents',async()=>{
  const f=await fixture('UNKNOWN_SESSION',false);f.send('mini.packet',f.packet(f.bad));f.send('mini.packet',f.packet(f.good));await vi.waitFor(()=>expect(f.messages.some(m=>m.type==='mini.ack')).toBe(true));expect(f.messages.some(m=>m.type==='mini.reject')).toBe(false);expect(f.ws.readyState).toBe(WebSocket.OPEN);
 });
});
