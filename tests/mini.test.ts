import {mkdtemp,writeFile,access,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe,it,expect,vi,afterEach } from 'vitest';
import { createHmac,randomUUID } from 'node:crypto';
import { createController } from '../apps/controller/src/server.js';
import { verifyMiniInitData,MiniTokens } from '../apps/controller/src/mini-auth.js';
import { MiniCipher,type MiniStore,type MiniSession,type MiniDeletion } from '../apps/controller/src/mini-store.js';
import { miniCommandSchema,type MiniCommand,type MiniPacket } from '../packages/protocol/src/index.js';
import { installMiniApp } from '../apps/controller/src/mini-app.js';
import { controllerConfigSchema } from '../apps/controller/src/config.js';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import type { TaskStore } from '../apps/controller/src/task-store.js';

const cleanup:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{vi.useRealTimers();await Promise.all(cleanup.splice(0).map(fn=>fn()));});
const bot='12345:test-token',owner='123';
function signed(user=owner,date=Math.floor(Date.now()/1000)) {
  const fields=new URLSearchParams({auth_date:String(date),query_id:'native-query',user:JSON.stringify({id:Number(user),first_name:'Dad'})});
  const data=[...fields].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join('\n');
  fields.set('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(bot).digest()).update(data).digest('hex'));return fields.toString();
}
const base=()=>({id:randomUUID(),sessionId:randomUUID(),projectId:'demo',actorId:owner,expiresAt:Date.now()+120000});
describe('Mini App authentication and storage',()=>{
  it('validates Telegram signature, owner, expiry, future timestamps and duplicate fields',()=>{
    expect(verifyMiniInitData(signed(),bot,owner)).toBe(true);
    expect(verifyMiniInitData(signed('456'),bot,owner)).toBe(false);
    expect(verifyMiniInitData(signed(),bot+'wrong',owner)).toBe(false);
    expect(verifyMiniInitData(signed(owner,Math.floor(Date.now()/1000)-301),bot,owner)).toBe(false);
    expect(verifyMiniInitData(signed(owner,Math.floor(Date.now()/1000)+100),bot,owner)).toBe(false);
    expect(verifyMiniInitData(signed()+'&auth_date=1',bot,owner)).toBe(false);
  });
  it('expires/revokes browser tokens and never uses bot/agent tokens as browser credentials',()=>{
    vi.useFakeTimers();const tokens=new MiniTokens(),token=tokens.issue();expect(tokens.valid(token)).toBe(true);expect(tokens.valid(bot)).toBe(false);tokens.revoke(token);expect(tokens.valid(token)).toBe(false);const next=tokens.issue();vi.advanceTimersByTime(3600001);expect(tokens.valid(next)).toBe(false);
  });
  it('encrypts at rest, detects corruption and refuses the wrong key',()=>{
    const cipher=new MiniCipher('ab'.repeat(32)),sealed=cipher.seal({text:'private source and cookie'});expect(sealed).not.toContain('private');expect(cipher.open(sealed)).toEqual({text:'private source and cookie'});expect(()=>new MiniCipher('cd'.repeat(32)).open(sealed)).toThrow();const bytes=Buffer.from(sealed,'base64');bytes[15]=bytes[15]!^1;expect(()=>cipher.open(bytes.toString('base64'))).toThrow();
  });
  it('rejects arbitrary RPC fields, unknown actions and malformed terminal dimensions',()=>{
    expect(miniCommandSchema.safeParse({...base(),action:'account/logout'}).success).toBe(false);
    expect(miniCommandSchema.safeParse({...base(),action:'open',cwd:'C:/outside'}).success).toBe(false);
    expect(miniCommandSchema.safeParse({...base(),action:'terminal.resize',cols:0,rows:5}).success).toBe(false);
  });
});
class MemoryMiniStore implements MiniStore {
  deletions=new Map<string,MiniDeletion>();
  async deletion(id:string){return this.deletions.get(id);}
  async deleting(id:string){return [...this.deletions.values()].find(row=>row.sessionId===id&&row.status!=='failed');}
  async beginDeletion(session:MiniSession,id:string){this.deletions.set(id,{id,sessionId:session.id,agentId:session.agentId??'rdp-01',projectId:session.projectId,status:'pending',sequence:0,artifacts:[]});}
  async failDeletion(id:string){const row=this.deletions.get(id);if(row?.status==='pending')row.status='failed';}
  async completeDeletion(id:string,sequence:number){const row=this.deletions.get(id)!;if(!row)throw new Error('UNKNOWN_DELETION');row.status='cleaning';row.sequence=sequence;this.rows.delete(row.sessionId);for(const [key,value]of this.commands)if(JSON.parse(value.fingerprint).sessionId===row.sessionId)this.commands.delete(key);return row.artifacts;}
  async finishDeletion(id:string){this.deletions.get(id)!.status='succeeded';}

  rows=new Map<string,MiniSession>();commands=new Map<string,{fingerprint:string;status:string}>();
  async metadata(id:string,patch:{title?:string;archived?:boolean}){Object.assign(this.rows.get(id)!,patch);}
  async sessions(){return[...this.rows.values()];}async session(id:string){return this.rows.get(id);}async create(id:string,projectId:string,agentId?:string){this.rows.set(id,{id,projectId,agentId,createdAt:Date.now(),updatedAt:Date.now(),cursor:0});}
  async command(command:MiniCommand){const fingerprint=JSON.stringify(command),old=this.commands.get(command.id);if(old&&old.fingerprint!==fingerprint)throw new Error('COMMAND_ID_CONFLICT');if(!old)this.commands.set(command.id,{fingerprint,status:'dispatching'});return{fresh:!old,status:old?.status??'dispatching'};}
  async commandStatus(id:string,status:string){this.commands.get(id)!.status=status;}
  private last?:MiniPacket;async packet(packet:MiniPacket){this.last=packet;return packet.sequence;}async packets(){return[];}async event(){return this.last?[this.last]:[];}
}
describe('Mini App HTTP bridge',()=>{
  async function fixture(dataDirectory?:string){const store=new MemoryMiniStore(),registry=new AgentRegistry(),send=vi.fn((_agent:string,_event:object)=>true);registry.observe('rdp-01',{hostname:'test',platform:'win32',release:'test',uptimeSeconds:0,totalMemoryBytes:1,freeMemoryBytes:1});registry.setCapabilities('rdp-01',['mini.remote','mini.sessions','mini.direct-terminal','mini.session-delete']);
    const config=controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(48),TELEGRAM_OWNER_ID:owner,MINI_APP_URL:'https://mini.example.test/mini-app',TELEGRAM_BOT_TOKEN:bot,...(dataDirectory?{MINI_APP_DATA_DIR:dataDirectory}:{})});
    const {app}=createController(config);
    const bridge=installMiniApp(app,config,store,{scripts:async()=>({projects:[{id:'demo',name:'Demo'}]})}as unknown as TaskStore,registry,send);cleanup.push(()=>app.close());
    const headers={origin:'https://mini.example.test'},auth=await app.inject({method:'POST',url:'/mini-api/auth',headers,payload:{initData:signed()}});return{app,store,send,registry,bridge,cookie:String(auth.headers['set-cookie']).split(';')[0]!,headers:{...headers,authorization:'Bearer '+auth.json().token}};
  }
  it('protects reads, rejects unauthorized origins and scopes state to the owner',async()=>{
    const f=await fixture();expect((await f.app.inject('/mini-api/state')).statusCode).toBe(401);expect((await f.app.inject({url:'/mini-api/state',headers:{...f.headers,origin:'https://evil.test'}})).statusCode).toBe(403);const response=await f.app.inject({url:'/mini-api/state',headers:f.headers});expect(response.statusCode).toBe(200);expect(response.json().online).toBe(true);expect(JSON.stringify(response.json())).not.toContain(bot);
  });
  it('renews an expired bearer with a private cookie and revokes it on logout',async()=>{
    const f=await fixture();vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.now()+3600001);
    expect((await f.app.inject({url:'/mini-api/state',headers:f.headers})).statusCode).toBe(401);
    const renew=await f.app.inject({method:'POST',url:'/mini-api/auth/renew',headers:{origin:f.headers.origin,cookie:f.cookie},payload:{}});expect(renew.statusCode).toBe(200);
    expect((await f.app.inject({method:'POST',url:'/mini-api/auth/renew',headers:{origin:'https://evil.test',cookie:f.cookie},payload:{}})).statusCode).toBe(403);
    const headers={...f.headers,authorization:'Bearer '+renew.json().token,cookie:f.cookie};expect((await f.app.inject({url:'/mini-api/state',headers})).statusCode).toBe(200);
    const logout=await f.app.inject({method:'POST',url:'/mini-api/logout',headers,payload:{}});expect(String(logout.headers['set-cookie'])).toContain('Max-Age=0');
    expect((await f.app.inject({method:'POST',url:'/mini-api/auth/renew',headers:{origin:f.headers.origin,cookie:f.cookie},payload:{}})).statusCode).toBe(401);
  });
  it('reports an upgrade requirement instead of sending new actions to legacy Agents',async()=>{
    const f=await fixture();f.registry.setCapabilities('rdp-01',['mini.remote']);const {actorId,...command}={...base(),action:'open',surface:'terminal'};
    const response=await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload:command});expect(response.statusCode).toBe(409);expect(response.json().code).toBe('DIRECT_TERMINAL_UPGRADE_REQUIRED');expect(f.send).not.toHaveBeenCalled();
  });
  it('validates session naming and restore, rejects direct archive spoofing and keeps offline archive visible',async()=>{
    const f=await fixture(),id=randomUUID();await f.store.create(id,'demo','rdp-01');const url='/mini-api/sessions/'+id;
    expect((await f.app.inject({method:'POST',url,headers:{origin:'https://mini.example.test'},payload:{title:'x'}})).statusCode).toBe(401);
    expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{title:'  Investigation  '}})).statusCode).toBe(200);expect((await f.store.session(id))?.title).toBe('Investigation');
    expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{title:' '}})).statusCode).toBe(400);expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{title:'x'.repeat(121)}})).statusCode).toBe(400);
    expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{archived:true}})).statusCode).toBe(400);
    f.send.mockReturnValueOnce(false);const {actorId,...command}={...base(),sessionId:id,action:'archive'};expect((await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload:command})).statusCode).toBe(409);expect((await f.store.session(id))?.archived).not.toBe(true);
    await f.store.metadata(id,{archived:true});expect((await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload:{...command,id:randomUUID(),action:'open'}})).statusCode).toBe(409);
    expect((await f.app.inject({method:'POST',url,headers:f.headers,payload:{restore:true}})).statusCode).toBe(200);expect((await f.store.session(id))?.archived).toBe(false);
  });
  it('binds the same project ID on two Agents to different sessions and rejects packet spoofing',async()=>{
    const store=new MemoryMiniStore();store.create=async(id,projectId,agentId)=>{store.rows.set(id,{id,projectId,agentId,createdAt:0,updatedAt:0,cursor:0});};
    const registry=new AgentRegistry(),metrics={hostname:'test',platform:'linux',release:'test',uptimeSeconds:0,totalMemoryBytes:1,freeMemoryBytes:1};for(const id of ['rdp-01','vps-01']){registry.observe(id,metrics);registry.setCapabilities(id,['mini.remote','mini.sessions','mini.terminal','mini.direct-terminal']);}
    const config=controllerConfigSchema.parse({AGENT_ID:'rdp-01',AGENT_TOKEN:'a'.repeat(48),AGENT_CREDENTIALS:JSON.stringify({'vps-01':'b'.repeat(48)}),TELEGRAM_OWNER_ID:owner,TELEGRAM_BOT_TOKEN:bot,MINI_APP_URL:'https://mini.example.test/mini-app'});
    const {app}=createController(config),send=vi.fn((_id:string,_event:object)=>true);cleanup.push(()=>app.close());const bridge=installMiniApp(app,config,store,{scripts:async()=>({projects:[{id:'demo',name:'Demo'}]})}as unknown as TaskStore,registry,send);
    const origin={origin:'https://mini.example.test'},auth=await app.inject({method:'POST',url:'/mini-api/auth',headers:origin,payload:{initData:signed()}}),headers={...origin,authorization:'Bearer '+auth.json().token};
    const state=(await app.inject({url:'/mini-api/state',headers})).json();expect(state.projects.map((p:any)=>p.agentId)).toEqual(['rdp-01','vps-01']);
    const {actorId,...command}={...base(),action:'open',agentId:'vps-01'};expect((await app.inject({method:'POST',url:'/mini-api/command',headers,payload:command})).statusCode).toBe(200);expect(send.mock.calls[0]?.[0]).toBe('vps-01');expect((await store.session(command.sessionId))?.agentId).toBe('vps-01');
    expect((await app.inject({method:'POST',url:'/mini-api/command',headers,payload:{...command,id:randomUUID(),agentId:'rdp-01'}})).statusCode).toBe(409);
    await expect(bridge.accept({sessionId:command.sessionId,sequence:1,eventId:randomUUID(),part:0,parts:1,body:'e30='},'rdp-01')).rejects.toThrow('WORKSPACE_MISMATCH');
  });
  it('rejects the retired chat and Git action routes before dispatch',async()=>{
    const f=await fixture();for(const fields of [{action:'turn',text:'run everything',mode:'code'},{action:'open',surface:'chat'},{action:'git.prepare'}]){
      const {actorId,...payload}={...base(),...fields};const response=await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload});expect(response.statusCode).toBe(410);expect(response.json().code).toBe('AI_CHAT_REMOVED');
    }expect(f.send).not.toHaveBeenCalled();
  });
  it('requires confirmation and an Agent receipt before purging, then ACKs a duplicate receipt without recreating the session',async()=>{
    const f=await fixture(),sessionId=randomUUID(),id=randomUUID();await f.store.create(sessionId,'demo','rdp-01');
    const payload={id,sessionId,agentId:'rdp-01',projectId:'demo',action:'delete',expiresAt:Date.now()+120000};const request={method:'POST' as const,url:'/mini-api/command',headers:f.headers,payload};
    expect((await f.app.inject(request)).statusCode).toBe(400);expect(f.send).not.toHaveBeenCalled();expect((await f.app.inject({...request,payload:{...payload,confirmed:true}})).statusCode).toBe(200);expect(await f.store.session(sessionId)).toBeDefined();
    const packet={sessionId,sequence:999,eventId:randomUUID(),part:0,parts:1,body:Buffer.from(JSON.stringify({kind:'command',data:{id,status:'accepted',action:'delete'}})).toString('base64')};
    await expect(f.bridge.accept(packet,'vps-01')).rejects.toThrow('WORKSPACE_MISMATCH');expect(await f.store.session(sessionId)).toBeDefined();
    await f.bridge.accept(packet,'rdp-01');await f.bridge.accept(packet,'rdp-01');expect(await f.store.session(sessionId)).toBeUndefined();expect((await f.app.inject({url:'/mini-api/deletions/'+id,headers:f.headers})).json().status).toBe('succeeded');expect(f.send.mock.calls.at(-1)?.[1]).toMatchObject({type:'mini.ack',payload:{sessionId,sequence:999}});
    expect((await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload:{...payload,id:randomUUID(),action:'open'}})).statusCode).toBe(409);
  });
  it('removes only session artifact files and can resume cleanup after a lost completion',async()=>{
    const dir=await mkdtemp(path.join(os.tmpdir(),'mini-delete-artifacts-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));const f=await fixture(dir),sessionId=randomUUID(),artifact=randomUUID(),id=randomUUID();await f.store.create(sessionId,'demo','rdp-01');
    await writeFile(path.join(dir,artifact+'.enc'),'private-artifact');await writeFile(path.join(dir,'project.txt'),'keep');
    await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload:{id,sessionId,projectId:'demo',expiresAt:Date.now()+60000,action:'delete',confirmed:true}});f.store.deletions.get(id)!.artifacts=[artifact];
    const packet={sessionId,sequence:5,eventId:randomUUID(),part:0,parts:1,body:Buffer.from(JSON.stringify({kind:'command',data:{id,action:'delete',status:'accepted'}})).toString('base64')};
    const finish=vi.spyOn(f.store,'finishDeletion').mockRejectedValueOnce(new Error('temporary failure'));
    await expect(f.bridge.accept(packet,'rdp-01')).rejects.toThrow('temporary failure');await expect(access(path.join(dir,artifact+'.enc'))).rejects.toThrow();expect(f.store.deletions.get(id)?.status).toBe('cleaning');
    await f.bridge.accept(packet,'rdp-01');expect(f.store.deletions.get(id)?.status).toBe('succeeded');await expect(access(path.join(dir,'project.txt'))).resolves.toBeUndefined();finish.mockRestore();
  });
  it('keeps history on offline dispatch and on a failed Agent close',async()=>{
    const f=await fixture(),sessionId=randomUUID();await f.store.create(sessionId,'demo','rdp-01');f.registry.disconnect('rdp-01');
    const payload={id:randomUUID(),sessionId,projectId:'demo',action:'delete',confirmed:true,expiresAt:Date.now()+120000};expect((await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload})).statusCode).toBe(409);expect(await f.store.session(sessionId)).toBeDefined();expect(f.store.deletions.size).toBe(0);
    f.registry.observe('rdp-01',{hostname:'test',platform:'win32',release:'test',uptimeSeconds:0,totalMemoryBytes:1,freeMemoryBytes:1});await f.app.inject({method:'POST',url:'/mini-api/command',headers:f.headers,payload});
    await f.bridge.accept({sessionId,sequence:1,eventId:randomUUID(),part:0,parts:1,body:Buffer.from(JSON.stringify({kind:'error',data:{commandId:payload.id,code:'SESSION_RECOVERY_REQUIRED'}})).toString('base64')},'rdp-01');expect(await f.store.session(sessionId)).toBeDefined();
  });
  it('dispatches once for an identical command and rejects workspace replacement/actor spoofing',async()=>{
    const f=await fixture(),{actorId,...payload}={...base(),action:'open'};const request={method:'POST' as const,url:'/mini-api/command',headers:f.headers,payload};expect((await f.app.inject(request)).statusCode).toBe(200);expect((await f.app.inject(request)).json().replayed).toBe(false);expect(f.send).toHaveBeenCalledTimes(1);
    expect((await f.app.inject({...request,payload:{...payload,id:randomUUID(),projectId:'other'}})).statusCode).toBe(409);expect((await f.app.inject({...request,payload:{...payload,actorId:'999'}})).statusCode).toBe(400);
  });
});
