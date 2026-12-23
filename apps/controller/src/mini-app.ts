import {installNotificationRoutes,type NotificationServices} from './notification-services.js';
import {MiniLogins} from './mini-login.js';
import {z} from 'zod';
import type {CodexAuthService} from './codex-auth-service.js';
import {workspaceActionSchema} from '@remote/protocol';
import type {WorkspaceService} from './workspace-service.js';
import{miniAssets}from'./mini-assets.js';
import {MiniTerminal}from'./mini-terminal.js';
import type { FastifyInstance } from 'fastify';
import { createHash, timingSafeEqual,randomUUID } from 'node:crypto';
import { readFile,mkdir,writeFile,unlink } from 'node:fs/promises';
import path from 'node:path';
import { miniCommandSchema,type MiniPacket } from '@remote/protocol';
import type { ControllerConfig } from './config.js';
import { MiniTokens,verifyMiniInitData } from './mini-auth.js';
import { MySqlMiniStore,type MiniStore } from './mini-store.js';
import type { AgentRegistry } from './agents.js';
import type { TaskStore } from './task-store.js';
import type { RowDataPacket } from 'mysql2/promise';

export function miniOrigins(config:ControllerConfig):Set<string> {
  const values=[config.MINI_APP_URL?new URL(config.MINI_APP_URL).origin:'',config.DASHBOARD_ORIGIN??'',...config.MINI_APP_ORIGINS.split(',').map(v=>v.trim())].filter(Boolean);
  for(const value of values){const u=new URL(value);if(u.origin!==value||u.username||u.password||(u.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(u.hostname)))throw new Error('INVALID_MINI_ORIGIN');}
  return new Set(values);
}
export function installMiniApp(app:FastifyInstance,config:ControllerConfig,store:MiniStore,tasks:TaskStore,registry:AgentRegistry,send:(id:string,event:object)=>boolean,workspaces?:WorkspaceService,authServices=new Map<string,CodexAuthService>(),notifications?:NotificationServices) {
  const logins=new MiniLogins(config.TELEGRAM_OWNER_ID!,store instanceof MySqlMiniStore?store.pool:undefined);
  const tokens=new MiniTokens(),origins=miniOrigins(config),attempts=new Map<string,{at:number;count:number}>();
  const online=(id=config.AGENT_ID)=>registry.list().some(agent=>agent.id===id&&agent.online&&agent.capabilities?.includes('mini.remote'));
  const envelope=(type:string,payload:unknown,agentId=config.AGENT_ID)=>({version:1,messageId:randomUUID(),agentId,timestamp:new Date().toISOString(),type,payload});
  const terminal=new MiniTerminal(store,tokens,origins,config.TELEGRAM_OWNER_ID!,(id=config.AGENT_ID)=>registry.list().some(agent=>agent.id===id&&agent.online&&agent.capabilities?.includes('mini.terminal')&&agent.capabilities?.includes('mini.direct-terminal')),(payload,id=config.AGENT_ID)=>send(id,envelope('mini.terminal.request',payload,id)),event=>app.log.warn(event,'Terminal flow control fault; content omitted'),config.AGENT_ID);
  app.addHook('onRequest',async(req,reply)=>{
    if(!req.url.startsWith('/mini-api/'))return;
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff');
    const origin=req.headers.origin;
    if(origin&&!origins.has(origin)){reply.code(403).send({code:'ORIGIN_DENIED'});return;}
    if(origin)reply.header('Access-Control-Allow-Origin',origin).header('Access-Control-Allow-Credentials','true').header('Vary','Origin');
    if(req.method==='OPTIONS'){reply.header('Access-Control-Allow-Headers','Authorization,Content-Type').header('Access-Control-Allow-Methods','GET,POST,OPTIONS').code(204).send();return;}
    if(req.method!=='GET'&&!origin){reply.code(403).send({code:'ORIGIN_REQUIRED'});return;}
    if(req.url==='/mini-api/auth'||req.url==='/mini-api/auth/renew')return;
    const authorization=req.headers.authorization;
    if(!authorization?.startsWith('Bearer ')||!tokens.valid(authorization.slice(7))){reply.code(401).send({code:'MINI_AUTH_REQUIRED'});}
  });
  app.options('/mini-api/*',async(_,reply)=>reply.code(204).send());
  app.post('/mini-api/auth',async(req,reply)=>{
    const key=req.ip,now=Date.now();let attempt=attempts.get(key);
    if(!attempt||now-attempt.at>60000){attempt={at:now,count:0};if(attempts.size>1024)attempts.clear();attempts.set(key,attempt);}
    if(++attempt.count>10)return reply.code(429).send({code:'AUTH_RATE_LIMIT'});
    const body=req.body as {initData?:unknown;password?:unknown}|undefined;
    const telegram=typeof body?.initData==='string'&&verifyMiniInitData(body.initData,config.TELEGRAM_BOT_TOKEN!,config.TELEGRAM_OWNER_ID!);
    const hash=(s:string)=>createHash('sha256').update(s).digest();
    const preview=config.MINI_APP_PREVIEW_ENABLED==='true'&&!!config.DASHBOARD_PASSWORD&&typeof body?.password==='string'&&body.password.length<=256&&timingSafeEqual(hash(body.password),hash(config.DASHBOARD_PASSWORD));
    if(!telegram&&!preview)return reply.code(401).send({code:'INVALID_TELEGRAM_SESSION'});
    const previous=logins.read(req.headers.cookie);await logins.revoke(previous);reply.header('Set-Cookie',logins.cookie(await logins.issue()));
    return{token:tokens.issue(),expiresIn:3600};
  });
  app.post('/mini-api/auth/renew',async(req,reply)=>{
    const key=req.ip+':renew',now=Date.now();let attempt=attempts.get(key);if(!attempt||now-attempt.at>60000){attempt={at:now,count:0};if(attempts.size>1024)attempts.clear();attempts.set(key,attempt);}if(++attempt.count>60)return reply.code(429).send({code:'AUTH_RATE_LIMIT'});
    if(!await logins.valid(logins.read(req.headers.cookie)))return reply.code(401).send({code:'TELEGRAM_REOPEN_REQUIRED'});
    return{token:tokens.issue(),expiresIn:3600};
  });
  app.post('/mini-api/logout',async(req,reply)=>{tokens.revoke(req.headers.authorization!.slice(7));await logins.revoke(logins.read(req.headers.cookie));reply.header('Set-Cookie',logins.cookie('',true));return{ok:true};});
  if(notifications)installNotificationRoutes(app,'/mini-api/notifications',notifications);
  const allowedAgents=[config.AGENT_ID,...Object.keys(JSON.parse(config.AGENT_CREDENTIALS??'{}'))];
  app.get('/mini-api/state',async()=>({agentId:config.AGENT_ID,online:online(),terminalFlowControl:true,agents:allowedAgents.map(id=>({id,online:online(id),capabilities:registry.list().find(a=>a.id===id)?.capabilities??[]})),projects:(await Promise.all(allowedAgents.map(async agentId=>(await tasks.scripts(agentId))?.projects.map(p=>({id:p.id,name:p.name,agentId,online:online(agentId)}))??[]))).flat(),sessions:await store.sessions()}));
  app.get('/mini-api/account/:agentId',async(req,reply)=>{const id=(req.params as {agentId:string}).agentId;if(!allowedAgents.includes(id)||!authServices.has(id))return reply.code(404).send({code:'CODEX_AUTH_UNAVAILABLE'});return authServices.get(id)!.view();});
  app.post('/mini-api/account/:agentId/check',async(req,reply)=>{const id=(req.params as {agentId:string}).agentId;if(!allowedAgents.includes(id)||!authServices.has(id))return reply.code(404).send({code:'CODEX_AUTH_UNAVAILABLE'});try{return await authServices.get(id)!.request(randomUUID(),'check');}catch{return reply.code(409).send({code:'CODEX_AUTH_BUSY_OR_UNVERIFIED'});}});
  app.post('/mini-api/workspace',async(req,reply)=>{
    const body=req.body as {agentId?:string;operation?:unknown}|undefined,operation=workspaceActionSchema.safeParse(body?.operation);
    if(!workspaces||!body?.agentId||!allowedAgents.includes(body.agentId)||!operation.success)return reply.code(400).send({code:'INVALID_WORKSPACE_REQUEST'});
    const projectId='projectId' in operation.data?operation.data.projectId:undefined;
    if(projectId&&!(await tasks.scripts(body.agentId))?.projects.some(p=>p.id===projectId))return reply.code(404).send({code:'UNKNOWN_PROJECT'});
    try{return await workspaces.request(body.agentId,operation.data);}catch(error){const code=error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'WORKSPACE_UNAVAILABLE';return reply.code(409).send({code});}
  });
  app.post('/mini-api/workspace/operations',async(req,reply)=>{
    const body=req.body as {agentId?:string;operation?:unknown;id?:string}|undefined,operation=workspaceActionSchema.safeParse(body?.operation);
    if(!workspaces||!body?.agentId||!allowedAgents.includes(body.agentId)||!operation.success||!body.id||!z.string().uuid().safeParse(body.id).success)return reply.code(400).send({code:'INVALID_WORKSPACE_REQUEST'});
    try{return await workspaces.begin(body.agentId,operation.data,body.id);}catch(error){const code=error instanceof Error&&/^[A-Z0-9_]+$/.test(error.message)?error.message:'WORKSPACE_UNAVAILABLE';return reply.code(409).send({code});}
  });
  app.get('/mini-api/workspace/operations/:id',async(req,reply)=>{
    const id=(req.params as {id:string}).id;if(!z.string().uuid().safeParse(id).success)return reply.code(400).send({code:'INVALID_OPERATION_ID'});
    const row=await workspaces?.operation(id);if(!row||!allowedAgents.includes(row.agentId))return reply.code(404).send({code:'WORKSPACE_OPERATION_NOT_FOUND'});
    const {fingerprint:_private,...receipt}=row;return receipt;
  });
  app.post('/mini-api/sessions/:id',async(req,reply)=>{
    const id=z.string().uuid().safeParse((req.params as {id:string}).id),patch=z.object({title:z.string().trim().min(1).max(120).optional(),restore:z.literal(true).optional()}).strict().safeParse(req.body);
    if(!id.success||!patch.success||(!patch.data.title&&!patch.data.restore))return reply.code(400).send({code:'INVALID_SESSION_UPDATE'});
    const session=await store.session(id.data);if(!session)return reply.code(404).send({code:'UNKNOWN_SESSION'});
    if(!allowedAgents.includes(session.agentId??config.AGENT_ID))return reply.code(403).send({code:'WORKSPACE_MISMATCH'});
    if(await store.deleting?.(id.data))return reply.code(409).send({code:'SESSION_DELETE_PENDING'});
    if(!store.metadata)return reply.code(409).send({code:'AGENT_UPGRADE_OR_CONNECTION_REQUIRED'});
    if(patch.data.restore&&(await store.sessions()).filter(s=>!s.archived).length>=80)return reply.code(409).send({code:'SESSION_LIMIT'});
    await store.metadata(id.data,{...(patch.data.title?{title:patch.data.title}:{}),...(patch.data.restore?{archived:false}:{})});return {ok:true};
  });
  app.get('/mini-api/deletions/:id',async(req,reply)=>{
    const id=(req.params as {id:string}).id;if(!z.string().uuid().safeParse(id).success)return reply.code(400).send({code:'INVALID_DELETION_ID'});
    const row=await store.deletion?.(id);if(!row||!allowedAgents.includes(row.agentId))return reply.code(404).send({code:'UNKNOWN_DELETION'});
    return{id:row.id,sessionId:row.sessionId,status:row.status};
  });
  app.post('/mini-api/command',async(req,reply)=>{
    const input=req.body as Record<string,unknown>|undefined;
    if(!input||'actorId'in input)return reply.code(400).send({code:'INVALID_COMMAND'});
    const parsed=miniCommandSchema.safeParse({...input,actorId:config.TELEGRAM_OWNER_ID});
    if(!parsed.success)return reply.code(400).send({code:'INVALID_COMMAND'});
    const command=parsed.data;
    if(!['open','close','archive','terminal.close','delete'].includes(command.action)||command.action==='open'&&command.surface==='chat')return reply.code(410).send({code:'AI_CHAT_REMOVED'});
    if(command.expiresAt<Date.now()||command.expiresAt>Date.now()+300000)return reply.code(400).send({code:'COMMAND_EXPIRED'});
    const session=await store.session(command.sessionId);
    const agentId=session?.agentId??command.agentId??config.AGENT_ID;
    if(!allowedAgents.includes(agentId)||(command.agentId&&command.agentId!==agentId))return reply.code(409).send({code:'WORKSPACE_MISMATCH'});
    if(command.action==='delete'&&(!store.beginDeletion||!registry.list().some(a=>a.id===agentId&&a.capabilities?.includes('mini.session-delete'))))return reply.code(409).send({code:'AGENT_UPGRADE_OR_CONNECTION_REQUIRED'});
    const deleting=await store.deleting?.(command.sessionId);
    if(deleting&&!(command.action==='delete'&&deleting.id===command.id))return reply.code(409).send({code:deleting.status==='succeeded'||deleting.status==='cleaning'?'SESSION_DELETED':'SESSION_DELETE_PENDING'});
    if(command.action==='open'&&!registry.list().some(a=>a.id===agentId&&a.capabilities?.includes('mini.direct-terminal')))return reply.code(409).send({code:'DIRECT_TERMINAL_UPGRADE_REQUIRED'});
    if((command.action==='archive'||command.action==='open'&&command.surface)&&!registry.list().some(a=>a.id===agentId&&a.capabilities?.includes('mini.sessions')))return reply.code(409).send({code:'AGENT_UPGRADE_OR_CONNECTION_REQUIRED'});
    if(!session) {
      if(command.action!=='open'||!(await tasks.scripts(agentId))?.projects.some(p=>p.id===command.projectId))return reply.code(404).send({code:'UNKNOWN_WORKSPACE'});
      if(!online(agentId))return reply.code(409).send({code:'AGENT_UPGRADE_OR_CONNECTION_REQUIRED'});
      await store.create(command.sessionId,command.projectId,agentId);
    }else if(session.archived&&!['archive','delete'].includes(command.action))return reply.code(409).send({code:'SESSION_ARCHIVED'});
    else if(session.projectId!==command.projectId)return reply.code(409).send({code:'WORKSPACE_MISMATCH'});
    if(command.action==='delete'&&!online(agentId))return reply.code(409).send({code:'AGENT_OFFLINE_NO_RETRY'});
    const record=await store.command(command);
    if(!record.fresh)return{status:record.status,replayed:false};
    if(command.action==='delete')try{await store.beginDeletion!(session!,command.id);}catch(error){await store.commandStatus(command.id,'failed');return reply.code(409).send({code:error instanceof Error&&['UNKNOWN_SESSION','SESSION_DELETE_PENDING'].includes(error.message)?error.message:'DELETE_UNAVAILABLE'});}
    const {agentId:_routingAgent,...wireCommand}=command;
    if(!online(agentId)||!send(agentId,envelope('mini.command',wireCommand,agentId))){await store.commandStatus(command.id,'not_dispatched');if(command.action==='delete')await store.failDeletion?.(command.id);return reply.code(409).send({code:'AGENT_OFFLINE_NO_RETRY'});}
    await store.commandStatus(command.id,'dispatched');return{status:'dispatched',id:command.id};
  });
  app.get('/mini-api/events/:id',async(req,reply)=>{
    const id=(req.params as {id:string}).id,after=Number((req.query as {after?:string}).after??0);
    if(!Number.isSafeInteger(after)||after<0)return reply.code(400).send({code:'INVALID_CURSOR'});
    const session=await store.session(id);if(!session)return reply.code(404).send({code:'UNKNOWN_SESSION'});
    return{packets:await store.packets(id,after),online:online(session.agentId)};
  });
  app.get('/mini-api/artifact/:sessionId/:hash',async(req,reply)=>{
    if(!(store instanceof MySqlMiniStore))return reply.code(404).send();
    const {sessionId,hash}=req.params as {sessionId:string;hash:string};
    if(!/^[a-f0-9]{64}$/.test(hash)||!await store.session(sessionId))return reply.code(404).send();
    const [rows]=await store.pool.execute<RowDataPacket[]>('SELECT * FROM raa_mini_artifacts WHERE session_id=? AND sha256=? AND expires_at>?',[sessionId,hash,Date.now()]);
    if(!rows[0])return reply.code(404).send({code:'ARTIFACT_EXPIRED'});
    const value=store.cipher.open(await readFile(path.join(config.MINI_APP_DATA_DIR!,`${rows[0].id}.enc`),'utf8'));
    return reply.header('Content-Security-Policy',"default-src 'none'").type(rows[0].mime).send(Buffer.from(value.body,'base64'));
  });
  // Static UI is deliberately separate from dashboard authentication.
  const assets=miniAssets();
  for(const [route,asset]of Object.entries(assets))app.get(route,async(_,reply)=>reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer').header('Content-Security-Policy',`default-src 'self'; script-src 'self' https://telegram.org https://cdn.jsdelivr.net; style-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'; connect-src 'self' ${[...origins,...[...origins].map(origin=>origin.replace(/^https:/,'wss:').replace(/^http:/,'ws:'))].join(' ')}; img-src 'self' blob:; frame-ancestors https://web.telegram.org https://*.telegram.org; base-uri 'none'; object-src 'none'`).type(asset.type).send(await readFile(asset.file,'utf8')));
  async function accept(packet:MiniPacket,agentId=config.AGENT_ID):Promise<void> {
    if(packet.parts===1&&packet.part===0&&store.deletion){
      let receipt:any;try{receipt=JSON.parse(Buffer.from(packet.body,'base64').toString());}catch{/* Normal event validation handles this separately. */}
      if(receipt?.kind==='command'&&receipt.data?.action==='delete'&&receipt.data.status==='accepted'&&typeof receipt.data.id==='string'){
        const row=await store.deletion(receipt.data.id);
        if(!row||row.sessionId!==packet.sessionId||row.agentId!==agentId||!store.completeDeletion||!store.finishDeletion)throw new Error('WORKSPACE_MISMATCH');
        const artifacts=await store.completeDeletion(row.id,packet.sequence);
        for(const id of artifacts){if(!z.string().uuid().safeParse(id).success||!config.MINI_APP_DATA_DIR)throw new Error('ARTIFACT_INVALID');try{await unlink(path.join(config.MINI_APP_DATA_DIR,id+'.enc'));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
        await store.finishDeletion(row.id);terminal.removeSession(packet.sessionId);
        send(agentId,envelope('mini.ack',{sessionId:packet.sessionId,sequence:packet.sequence},agentId));return;
      }
    }
    const session=await store.session(packet.sessionId);if(!session)throw new Error("UNKNOWN_SESSION");if((session.agentId??config.AGENT_ID)!==agentId)throw new Error("WORKSPACE_MISMATCH");
    const cursor=await store.packet(packet);
    if(packet.part===packet.parts-1){
      const parts=await store.event(packet.sessionId,packet.eventId);
      if(parts.length===packet.parts&&parts.every((p,i)=>p.part===i)){
        const event=JSON.parse(Buffer.concat(parts.map(p=>Buffer.from(p.body,'base64'))).toString());
        if(event.kind==='state'&&typeof event.data?.status==='string')await store.terminalState?.(packet.sessionId,event.data.status,packet.sequence);
        if(event.kind==='command'&&typeof event.data?.id==='string'){if(event.data.action==='archive')await store.archiveReceipt?.(packet.sessionId,event.data.id);await store.commandStatus(event.data.id,'accepted');}
        if(event.kind==='error'&&typeof event.data?.commandId==='string'){await store.commandStatus(event.data.commandId,'failed');await store.failDeletion?.(event.data.commandId);}
        if(event.kind==='artifact'&&store instanceof MySqlMiniStore&&event.data.body){await saveArtifact(packet.sessionId,event.data,store);const {body,...metadata}=event.data;await store.artifactMetadata(parts,metadata);}
      }
    }
    send(agentId,envelope('mini.ack',{sessionId:packet.sessionId,sequence:cursor},agentId));
  }
  async function saveArtifact(sessionId:string,data:any,sql:MySqlMiniStore):Promise<void> {
    if(typeof data.body!=='string'||data.body.length>1_048_576||!['image/png','image/jpeg'].includes(data.mime))return;
    const bytes=Buffer.from(data.body,'base64'),hash=createHash('sha256').update(bytes).digest('hex');if(hash!==data.id)return;
    const png=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])),jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255;
    if((data.mime==='image/png'&&!png)||(data.mime==='image/jpeg'&&!jpeg))throw new Error('ARTIFACT_INVALID');
    const [existing]=await sql.pool.execute<RowDataPacket[]>('SELECT id FROM raa_mini_artifacts WHERE session_id=? AND sha256=?',[sessionId,hash]);if(existing.length)return;
    const id=randomUUID();await mkdir(config.MINI_APP_DATA_DIR!,{recursive:true,mode:0o700});
    const file=path.join(config.MINI_APP_DATA_DIR!,`${id}.enc`);await writeFile(file,sql.cipher.seal({body:data.body}),{mode:0o600,flag:'wx'});
    try{await sql.pool.execute('INSERT INTO raa_mini_artifacts VALUES(?,?,?,?,?,?,?)',[id,sessionId,hash,String(data.name).slice(0,120),data.mime,bytes.length,Date.now()+7*86400000]);}catch(error){await unlink(file);throw error;}
  }
  let cleaning=false;
  const retention=setInterval(()=>{if(cleaning||!(store instanceof MySqlMiniStore))return;cleaning=true;void(async()=>{
    const [expired]=await store.pool.execute<RowDataPacket[]>('SELECT id FROM raa_mini_artifacts WHERE expires_at<? LIMIT 100',[Date.now()]);
    for(const row of expired){await unlink(path.join(config.MINI_APP_DATA_DIR!,`${row.id}.enc`)).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;});await store.pool.execute('DELETE FROM raa_mini_artifacts WHERE id=?',[row.id]);}
  })().catch(()=>app.log.warn('Mini App artifact retention pending')).finally(()=>{cleaning=false;});},3600000);retention.unref();
  app.addHook('onClose',async()=>{clearInterval(retention);await terminal.close();});
  return{accept,terminal};
}
