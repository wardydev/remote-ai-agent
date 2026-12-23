import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID,createHmac } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { controllerConfigSchema } from '../apps/controller/src/config.js';
import { createController } from '../apps/controller/src/server.js';
import { startAgent } from '../apps/agent/src/client.js';
import { agentConfigSchema } from '../apps/agent/src/config.js';
import type { TaskStore } from '../apps/controller/src/task-store.js';
import type {MiniStore}from'../apps/controller/src/mini-store.js';

const token = 'a'.repeat(64);
const config = controllerConfigSchema.parse({ AGENT_ID: 'rdp-01', AGENT_TOKEN: token, LOG_LEVEL: 'silent' });
const metrics = { hostname: 'test', platform: 'win32', release: 'test', uptimeSeconds: 10, totalMemoryBytes: 100, freeMemoryBytes: 50 };
const cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

async function fixture() {
  const controller = createController(config);
  const address = await controller.app.listen({ host: '127.0.0.1', port: 0 });
  cleanup.push(() => controller.app.close());
  const url = address.replace('http:', 'ws:') + '/agent';
  return { ...controller, url };
}
function connect(url: string) {
  const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}`, 'x-agent-id': 'rdp-01' } });
  cleanup.push(() => ws.terminate());
  return ws;
}
function register(ws: WebSocket, agentId = 'rdp-01', scripts = false) {
  ws.send(JSON.stringify({ version: 1, messageId: randomUUID(), agentId, timestamp: new Date().toISOString(), type: 'agent.register',
    payload: { agentVersion: '0.1.0', metrics, capabilities: ['system.status',...(scripts ? ['script.control'] : [])] } }));
}

describe('real Controller WebSocket handshake', () => {
  it('registers a workspace through the actual Agent transport and republishes the registry',async()=>{
    const dir=await realpath(await mkdtemp(path.join(os.tmpdir(),'arkad-agent-workspace-'))),root=path.join(dir,'workspaces'),existing=path.join(root,'existing'),data=path.join(dir,'private'),registryFile=path.join(dir,'registry.json');await mkdir(existing,{recursive:true});await mkdir(data);await writeFile(registryFile,JSON.stringify({configRevision:1,allowedExecutables:[process.execPath],projects:[{id:'manager',name:'Manager',path:root,scripts:[]}]}));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
    const registries=new Map<string,any>(),taskStore={recover:vi.fn(async()=>{}),uncertain:vi.fn(async()=>[]),claim:vi.fn(async()=>undefined),heartbeat:vi.fn(async()=>{}),registry:vi.fn(async(id:string,value:any)=>{registries.set(id,value);}),scripts:vi.fn(async(id:string)=>registries.get(id))};
    const bot='1000:test-token',origin='https://mini.example.test',cfg=controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:token,AGENT_CREDENTIALS:JSON.stringify({'vps-01':'b'.repeat(64)}),LOG_LEVEL:'silent',TELEGRAM_OWNER_ID:'123',TELEGRAM_BOT_TOKEN:bot,MINI_APP_URL:origin+'/mini-app',MINI_APP_ENABLED:'true',TASKS_ENABLED:'true',MINI_APP_DATA_KEY:'ab'.repeat(32),MINI_APP_DATA_DIR:path.join(dir,'controller')});
    const controller=createController(cfg,taskStore as unknown as TaskStore,{}as MiniStore);cleanup.push(()=>controller.app.close());const address=await controller.app.listen({host:'127.0.0.1',port:0});
    const agent=startAgent(agentConfigSchema.parse({AGENT_ID:'vps-01',AGENT_TOKEN:'b'.repeat(64),CONTROLLER_URL:address.replace('http:','ws:')+'/agent',LOG_LEVEL:'silent',SCRIPT_CONTROL_ENABLED:'true',AGENT_DATA_DIR:data,SCRIPT_REGISTRY_FILE:registryFile,REMOTE_CODEX_ENABLED:'true',CODEX_AUTH_ENABLED:'true',CODEX_USAGE_ENABLED:'false',WORKSPACE_MANAGEMENT_ENABLED:'true',WORKSPACE_ROOT:root}));cleanup.push(()=>agent.stop());
    await vi.waitFor(()=>expect(registries.has('vps-01')).toBe(true));
    const fields=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:123})});fields.set('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(bot).digest()).update([...fields].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join('\n')).digest('hex'));
    const auth=await controller.app.inject({method:'POST',url:'/mini-api/auth',headers:{origin},payload:{initData:fields.toString()}}),headers={origin,authorization:'Bearer '+auth.json().token};
    const plan=await controller.app.inject({method:'POST',url:'/mini-api/workspace',headers,payload:{agentId:'vps-01',operation:{action:'project.plan',project:{id:'existing',name:'Existing',source:'folder',location:existing}}}});expect(plan.json()).toMatchObject({ok:true});expect(registries.get('vps-01').projects).toHaveLength(1);
    const apply=await controller.app.inject({method:'POST',url:'/mini-api/workspace',headers,payload:{agentId:'vps-01',operation:{action:'project.apply',reviewId:plan.json().data.reviewId}}});expect(apply.json()).toMatchObject({ok:true,data:{projectId:'existing',codeReady:true,runtimeReady:false}});await vi.waitFor(()=>expect(registries.get('vps-01').projects.some((p:any)=>p.id==='existing')).toBe(true));
    const profile={id:'admin',name:'Admin',origin:'https://backend.example.test',entryPath:'/',purpose:'Service IDs',credentialId:'admin-cookie',expiresAt:new Date(Date.now()+3600000).toISOString()};const saved=await controller.app.inject({method:'POST',url:'/mini-api/workspace',headers,payload:{agentId:'vps-01',operation:{action:'backend.put',projectId:'existing',profile,cookie:'session=synthetic-private-cookie'}}});expect(saved.json()).toMatchObject({ok:true});expect(saved.body).not.toContain('synthetic-private-cookie');
  });
  it('authenticates two Agents independently and disconnecting one preserves the other',async()=>{
    const c=createController(controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:token,AGENT_CREDENTIALS:JSON.stringify({'vps-01':'b'.repeat(64)}),LOG_LEVEL:'silent'}));cleanup.push(()=>c.app.close());const address=await c.app.listen({host:'127.0.0.1',port:0}),url=address.replace('http:','ws:')+'/agent';
    const first=connect(url);await once(first,'open');let ack=once(first,'message');register(first);await ack;
    const second=new WebSocket(url,{headers:{authorization:'Bearer '+'b'.repeat(64),'x-agent-id':'vps-01'}});cleanup.push(()=>second.terminate());await once(second,'open');ack=once(second,'message');register(second,'vps-01');await ack;await vi.waitFor(()=>expect(c.registry.list().filter(a=>a.online)).toHaveLength(2));
    first.close();await once(first,'close');await vi.waitFor(()=>expect(c.registry.list().find(a=>a.id==='rdp-01')?.online).toBe(false));expect(c.registry.list().find(a=>a.id==='vps-01')?.online).toBe(true);expect(second.readyState).toBe(WebSocket.OPEN);
    const wrong=new WebSocket(url,{headers:{authorization:'Bearer '+token,'x-agent-id':'vps-01'}});wrong.on('error',()=>{});await new Promise<void>(resolve=>wrong.once('unexpected-response',(_req,response)=>{expect(response.statusCode).toBe(401);response.resume();resolve();}));wrong.terminate();
  });
  it('closes an HTTP server with an upgraded Agent still connected',async()=>{
    const controller=await fixture(),ws=connect(controller.url);await once(ws,'open');const ack=once(ws,'message');register(ws);await ack;
    let timer:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([controller.app.close(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('UPGRADED_SOCKET_SHUTDOWN_HUNG')),2000);})]);}finally{clearTimeout(timer);}
  });
  it('relays real browser/Agent terminal WebSockets without durable task or packet writes',async()=>{
    const id=randomUUID(),bot='1000:test-token',origin='https://mini.example.test';
    const c=controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:token,LOG_LEVEL:'silent',TASKS_ENABLED:'true',TELEGRAM_OWNER_ID:'123',TELEGRAM_BOT_TOKEN:bot,MINI_APP_ENABLED:'true',MINI_APP_URL:origin+'/mini-app',MINI_APP_DATA_KEY:'ab'.repeat(32),MINI_APP_DATA_DIR:'/tmp/mini-connection-test'});
    const taskStore={recover:vi.fn(async()=>{}),uncertain:vi.fn(async()=>[]),claim:vi.fn(async()=>undefined),event:vi.fn()};
    const miniStore={session:vi.fn(async(value:string)=>value===id?{id,projectId:'second',createdAt:0,updatedAt:0,cursor:0}:undefined),command:vi.fn(),packet:vi.fn()};
    const controller=createController(c,taskStore as unknown as TaskStore,miniStore as unknown as MiniStore);cleanup.push(()=>controller.app.close());
    const address=await controller.app.listen({host:'127.0.0.1',port:0}),agent=connect(address.replace('http:','ws:')+'/agent');await once(agent,'open');
    let next=once(agent,'message');agent.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:'rdp-01',timestamp:new Date().toISOString(),type:'agent.register',payload:{agentVersion:'0.1.0',metrics,capabilities:['system.status','mini.remote','mini.terminal','mini.direct-terminal']}}));await next;
    const fields=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:123})});fields.set('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(bot).digest()).update([...fields].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join('\n')).digest('hex'));
    const auth=await controller.app.inject({method:'POST',url:'/mini-api/auth',headers:{origin},payload:{initData:fields.toString()}});expect(auth.statusCode).toBe(200);
    const browser=new WebSocket(address.replace('http:','ws:')+'/mini-api/terminal',{origin});cleanup.push(()=>browser.terminate());await once(browser,'open');
    next=once(agent,'message');browser.send(JSON.stringify({type:'auth',token:auth.json().token,sessionId:id}));const request=JSON.parse((await next)[0].toString());expect(request.type).toBe('mini.terminal.request');expect(request.payload).toMatchObject({action:'attach',sessionId:id,projectId:'second',actorId:'123'});
    const binding={connectionId:request.payload.connectionId,sessionId:id},send=(payload:unknown)=>agent.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:'rdp-01',timestamp:new Date().toISOString(),type:'mini.terminal.frame',payload}));
    next=once(browser,'message');send({...binding,type:'state',status:'ready',cwd:'C:/work/second',reset:true});expect(JSON.parse((await next)[0].toString()).cwd).toBe('C:/work/second');
    next=once(agent,'message');browser.send(JSON.stringify({type:'input',sequence:1,data:'echo Dad\r'}));expect(JSON.parse((await next)[0].toString()).payload).toMatchObject({action:'input',sequence:1,data:'echo Dad\r'});
    next=once(browser,'message');send({...binding,type:'output',data:Buffer.from('Dad\r\n').toString('base64')});expect(Buffer.from(JSON.parse((await next)[0].toString()).data,'base64').toString()).toBe('Dad\r\n');
    expect(taskStore.event).not.toHaveBeenCalled();expect(miniStore.command).not.toHaveBeenCalled();expect(miniStore.packet).not.toHaveBeenCalled();
  });
  it('rejects an unauthenticated connection before registering an agent', async () => {
    const controller = await fixture();
    const ws = new WebSocket(controller.url);
    cleanup.push(() => ws.terminate());
    ws.on('error', () => {});
    const response = await new Promise<number | undefined>(resolve => {
      ws.on('unexpected-response', (_request, result) => { result.resume(); resolve(result.statusCode); ws.terminate(); });
    });
    expect(response).toBe(401);
    expect(controller.registry.list()).toEqual([]);
  });
  it('registers an authorized agent and retains offline observation after disconnect', async () => {
    const controller = await fixture();
    const ws = connect(controller.url);
    await once(ws, 'open');
    const response = once(ws, 'message');
    register(ws);
    const [data] = await response;
    expect(JSON.parse(data.toString()).type).toBe('agent.registered');
    expect(controller.registry.list()[0]?.online).toBe(true);
    const closed = once(ws, 'close');
    ws.close();
    await closed;
    // Server observes closure asynchronously, so wait for its own close event processing.
    await vi.waitFor(() => expect(controller.registry.list()[0]?.online).toBe(false));
    expect((await controller.app.inject('/health')).json()).toEqual({ status: 'ok', phase: 'foundation', protocolVersion: 1 });
  });
  it('rejects an identity mismatch inside an authenticated connection', async () => {
    const controller = await fixture();
    const ws = connect(controller.url);
    await once(ws, 'open');
    const closed = once(ws, 'close');
    register(ws, 'rdp-02');
    const [code] = await closed;
    expect(code).toBe(1008);
    expect(controller.registry.list()).toEqual([]);
  });
  it('does not let a replaced connection mark the current agent offline', async () => {
    const controller = await fixture();
    const old = connect(controller.url);
    await once(old, 'open');
    let ack = once(old, 'message'); register(old); await ack;
    const oldClosed = once(old, 'close');
    const current = connect(controller.url);
    await once(current, 'open');
    ack = once(current, 'message'); register(current); await ack;
    await oldClosed;
    expect(controller.registry.list()[0]?.online).toBe(true);
  });
  it('reads usage across the actual Controller/Agent protocol and reuses cache', async () => {
    const controller = await fixture();
    const readUsage = vi.fn(async () => ({ ok: true as const, usage: {
      fetchedAt: new Date().toISOString(), plan: 'plus' as const,
      buckets: [{ id: 'codex', primary: { usedPercent: 8, windowDurationMins: 300, resetsAt: null }, secondary: null }],
    } }));
    const agent = startAgent(agentConfigSchema.parse({ AGENT_ID: 'rdp-01', AGENT_TOKEN: token,
      CONTROLLER_URL: controller.url, LOG_LEVEL: 'silent' }), { readUsage });
    cleanup.push(() => agent.stop());
    await vi.waitFor(() => expect(controller.registry.list()[0]?.capabilities).toContain('codex.usage'));
    const result = await controller.usage.read('rdp-01');
    expect(result.usage?.buckets[0]?.primary?.usedPercent).toBe(8);
    expect(result.error).toBeUndefined();
    expect((await controller.usage.read('rdp-01')).cached).toBe(true);
    expect(readUsage).toHaveBeenCalledTimes(1);
  });
  it('acknowledges a task event only after its durable persistence resolves', async () => {
    let commit!: (accepted: boolean) => void;
    const store = { registry: vi.fn(async () => {}),recover: vi.fn(async () => {}),uncertain: vi.fn(async () => []),
      claim: vi.fn(async () => undefined),event: vi.fn(() => new Promise<boolean>(resolve => { commit = resolve; })) };
    const controller = createController(config,store as unknown as TaskStore);
    cleanup.push(() => controller.app.close());
    const address = await controller.app.listen({ host: '127.0.0.1',port: 0 });
    const ws = connect(address.replace('http:','ws:')+'/agent');
    await once(ws,'open');
    const registered = once(ws,'message'); register(ws,'rdp-01',true); await registered;
    const messages = vi.fn(); ws.on('message',data => messages(JSON.parse(data.toString())));
    const eventId = randomUUID();
    ws.send(JSON.stringify({ version: 1,messageId: randomUUID(),agentId: 'rdp-01',timestamp: new Date().toISOString(),type: 'task.event',
      payload: { taskId: randomUUID(),eventId,sequence: 1,status: 'accepted' } }));
    await vi.waitFor(() => expect(store.event).toHaveBeenCalledOnce());
    expect(messages).not.toHaveBeenCalled();
    commit(true);
    await vi.waitFor(() => expect(messages).toHaveBeenCalledWith(expect.objectContaining({ type: 'event.ack',payload: { eventId } })));
  });
});
