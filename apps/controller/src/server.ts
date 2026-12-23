import {NotificationServices} from './notification-services.js';
import {MiniFailureDiagnostics,miniFailureCode} from './mini-diagnostics.js';
import {WorkspaceService} from './workspace-service.js';
import { installMiniApp } from './mini-app.js';
import { MySqlMiniStore,type MiniStore } from './mini-store.js';
import { MySqlTaskStore } from './task-store.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { agentEventSchema, MAX_PAYLOAD_BYTES, OFFLINE_MS } from '@remote/protocol';
import Fastify from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';
import type { ControllerConfig } from './config.js';
import { AgentRegistry } from './agents.js';
import { UsageService } from './usage.js';
import{InspectionService}from'./inspection.js';
import { CredentialService } from './credentials.js';
import { TaskService } from './tasks.js';
import type { TaskStore } from './task-store.js';
import { RegistryManagement,TelemetryCache } from './registry-management.js';
import { installDashboard } from './dashboard.js';
import {CodexAuthGroups,MySqlAuthGroupStore,type AuthGroupStore} from './codex-auth-groups.js';
import { CodexAuthService } from './codex-auth-service.js';

export function validAgentCredentials(expectedId: string, expectedToken: string, id: string | undefined, authorization: string | undefined): boolean {
  if (id !== expectedId || !authorization?.startsWith('Bearer ')) return false;
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(authorization.slice(7)), hash(expectedToken));
}

export function createController(config: ControllerConfig, taskStore?: TaskStore, miniStore?: MiniStore, authGroupStore?:AuthGroupStore) {
  const app = Fastify({ logger: {
    level: config.LOG_LEVEL,
    redact: ['req.headers.authorization', 'req.headers.cookie','req.body.cookie','req.body.operation.cookie','req.body.operation.content', 'token', 'password'],
  }, disableRequestLogging: true, bodyLimit: MAX_PAYLOAD_BYTES });
  const miniFailures=new MiniFailureDiagnostics(event=>app.log.error(event,'Mini App packet not acknowledged; payload omitted'));
  const registry = new AgentRegistry();
  const agentCredentials:Record<string,string>={[config.AGENT_ID]:config.AGENT_TOKEN,...JSON.parse(config.AGENT_CREDENTIALS??'{}')};
  const sockets = new Map<string, WebSocket>();
  const send = (id: string, message: object) => {
    const ws = sockets.get(id);
    if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > MAX_PAYLOAD_BYTES*8) return false;
    try { ws.send(JSON.stringify(message)); return true; }
    catch { return false; }
  };
  const usage = new UsageService(registry,send);
  const tasks = taskStore ? new TaskService(taskStore,registry,config.AGENT_ID,config.AGENT_TOKEN,send,config.TELEGRAM_OWNER_ID) : undefined;
  const taskServices=new Map<string,TaskService>(tasks?[[config.AGENT_ID,tasks]]:[]);
  if(taskStore)for(const[id,token]of Object.entries(agentCredentials))if(id!==config.AGENT_ID)taskServices.set(id,new TaskService(taskStore,registry,id,token,send,config.TELEGRAM_OWNER_ID));
  const inspection=tasks?new InspectionService(tasks,config.TELEGRAM_OWNER_ID??'',send):undefined;
  const credentials=tasks?new CredentialService(tasks,config.TELEGRAM_OWNER_ID??'',send):undefined;
  const registryManagement = taskStore ? new RegistryManagement(taskStore,registry,config.AGENT_ID,config.TELEGRAM_OWNER_ID ?? '',send) : undefined;
  const registryServices=new Map<string,RegistryManagement>(registryManagement?[[config.AGENT_ID,registryManagement]]:[]);
  if(taskStore)for(const id of taskServices.keys())if(!registryServices.has(id))registryServices.set(id,new RegistryManagement(taskStore,registry,id,config.TELEGRAM_OWNER_ID??'',send));
  const telemetry = new TelemetryCache();
  const telemetryServices=new Map<string,TelemetryCache>([[config.AGENT_ID,telemetry]]);
  for(const id of taskServices.keys())if(!telemetryServices.has(id))telemetryServices.set(id,new TelemetryCache());
  const notifications=taskStore?new NotificationServices(JSON.parse(config.NOTIFICATION_SERVICES),config.TELEGRAM_OWNER_ID??'',taskStore,taskServices,registryServices,telemetryServices):undefined;
  const codexAuth=config.CODEX_AUTH_ENABLED==='true'&&taskStore?.auth?new CodexAuthService(taskStore.auth,registry,config.AGENT_ID,config.TELEGRAM_OWNER_ID!,send,usage):undefined;
  const authServices=new Map<string,CodexAuthService>(codexAuth?[[config.AGENT_ID,codexAuth]]:[]);
  if(codexAuth&&taskStore?.auth)for(const id of Object.keys(agentCredentials))if(id!==config.AGENT_ID)authServices.set(id,new CodexAuthService(taskStore.auth,registry,id,config.TELEGRAM_OWNER_ID!,send,usage));
  const groupStore=authGroupStore??(taskStore instanceof MySqlTaskStore?new MySqlAuthGroupStore(taskStore.pool):undefined);
  const authGroups=codexAuth&&groupStore?new CodexAuthGroups(groupStore,authServices,registry,config.TELEGRAM_OWNER_ID!,send):undefined;
  for(const [agentId,service] of authServices){service.groupGuard=async()=>!!authGroups&&await authGroups.busy();const taskService=taskServices.get(agentId);if(taskService)taskService.authGuard=async()=>{const state=await service.store.state(agentId);return !state.activeOperationId&&state.state?.status==='signed_in'&&!await service.groupGuard!();};}
  if (config.DASHBOARD_ENABLED === 'true' && tasks && registryManagement) installDashboard(app,config,{ tasks,registry,registryManagement,telemetry,usage,codexAuth,authGroups,authServices,credentials,notifications });
  const miniData=miniStore??(config.MINI_APP_ENABLED==='true'&&taskStore instanceof MySqlTaskStore?new MySqlMiniStore(taskStore.pool,config.TELEGRAM_OWNER_ID!,config.AGENT_ID,config.MINI_APP_DATA_KEY!):undefined);
  if(config.MINI_APP_ENABLED==='true'&&(!miniData||!taskStore))throw new Error('Mini App persistence required');
  const workspaces=new WorkspaceService(config.TELEGRAM_OWNER_ID??'',id=>registry.list().some(a=>a.id===id&&a.online&&a.capabilities?.includes('workspace.manage')),send,taskStore instanceof MySqlTaskStore?taskStore.pool:undefined);
  const mini=config.MINI_APP_ENABLED==='true'&&miniData&&taskStore?installMiniApp(app,config,miniData,taskStore,registry,send,workspaces,authServices,notifications):undefined;
  const taskTimer = setInterval(() => { void Promise.all([...taskServices.values()].map(service=>service.tick())).catch(() => app.log.error('Task queue operation failed; no task automatically replayed')); },1000);
  taskTimer.unref();
  const registryTimer = setInterval(() => { void Promise.all([...registryServices.values()].map(service=>service.tick())).catch(() => app.log.error('Registry queue operation failed')); },2000);
  registryTimer.unref();
  const authTimer=setInterval(()=>{void Promise.all([...authServices.values()].map(service=>service.tick())).then(()=>authGroups?.tick()).catch(()=>app.log.error('Codex auth persistence unavailable'));},1000);authTimer.unref();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES, perMessageDeflate: false });

  // Deliberately contains no registry, credentials, or machine metrics.
  app.get('/health', async () => ({ status: 'ok', phase: 'foundation', protocolVersion: 1 }));

  app.server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {});
    if(mini?.terminal.upgrade(request,socket,head))return;
    const idHeader = request.headers['x-agent-id'];
    const id = typeof idHeader === 'string' ? idHeader : undefined;
    if (request.url !== '/agent' || (!id||!Object.hasOwn(agentCredentials,id)||!agentCredentials[id]||!validAgentCredentials(id, agentCredentials[id]!, id, request.headers.authorization))) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, ws => {
      const agentId = id!;
      const agentTasks=taskServices.get(agentId),agentAuth=authServices.get(agentId);
      let registered = false;
      let durableEvents = Promise.resolve();
      let pendingEvents = 0;
      const pendingMiniPackets=new Set<string>();
      let lastSeen = Date.now();
      const registrationTimeout = setTimeout(() => ws.close(1008, 'Registration timeout'), 10_000);
      registrationTimeout.unref();
      const watchdog = setInterval(() => {
        if (Date.now() - lastSeen >= OFFLINE_MS) ws.terminate();
      }, 5_000);
      watchdog.unref();

      ws.on('error', () => app.log.warn({ agentId }, 'Agent transport error'));
      ws.on('message', (data, isBinary) => {
        if (isBinary) { ws.close(1008, 'Text JSON required'); return; }
        let input: unknown;
        try { input = JSON.parse(data.toString()); }
        catch { ws.close(1008, 'Invalid JSON'); return; }
        const parsed = agentEventSchema.safeParse(input);
        if (!parsed.success || parsed.data.agentId !== agentId) {
          ws.close(1008, 'Invalid protocol event'); return;
        }
        const event = parsed.data;
        if (Math.abs(Date.now() - Date.parse(event.timestamp)) > 120_000) {
          ws.close(1008, 'Stale timestamp'); return;
        }
        if(event.type==='workspace.progress'){if(registered&&sockets.get(agentId)===ws)void workspaces.progress(agentId,event.payload.id,event.payload.stage).catch(()=>app.log.warn('Workspace progress persistence unavailable'));return;}
        if(event.type==='workspace.result'){if(registered&&sockets.get(agentId)===ws)void workspaces.result(agentId,event.payload).catch(()=>app.log.error('Workspace result persistence unavailable'));return;}
        if(event.type==='codex.auth.transfer.offer'||event.type==='codex.auth.transfer.bundle'){
          if(registered&&sockets.get(agentId)===ws&&registry.list().some(a=>a.id===agentId&&a.capabilities?.includes('codex.auth.transfer'))){
           if(pendingEvents>=100){ws.close(1013,'Persistence backpressure');return;}pendingEvents++;
           durableEvents=durableEvents.then(async()=>{if(sockets.get(agentId)!==ws)return;if(event.type==='codex.auth.transfer.offer')await authGroups?.offer(agentId,event.payload);else await authGroups?.bundle(agentId,event.payload);}).catch(()=>app.log.error('Codex credential transfer unavailable; payload omitted')).finally(()=>{pendingEvents--;});
          }return;
        }
        if(event.type==='inspection.result'){if(agentId===config.AGENT_ID&&registered&&sockets.get(agentId)===ws)inspection?.result(event.payload);return;}
        if (event.type === 'agent.register') {
          if (registered) { ws.close(1008, 'Already registered'); return; }
          registered = true;
          clearTimeout(registrationTimeout);
          const previous = sockets.get(agentId);
          if (previous) {
            mini?.terminal.disconnect(agentId);agentAuth?.disconnect();
            usage.disconnect(agentId);
            void agentTasks?.disconnect().catch(() => app.log.error('Could not persist replaced Agent state'));
          }
          sockets.set(agentId, ws);
          previous?.close(1000, 'Replaced by new connection');
          ws.send(JSON.stringify({
            version: 1, messageId: randomUUID(), agentId, timestamp: new Date().toISOString(),
            type: 'agent.registered', payload: { heartbeatMs: 15_000 },
          }));
          app.log.info({ agentId }, 'Agent registered');
        } else if (!registered) {
          ws.close(1008, 'Register first'); return;
        }
        if (sockets.get(agentId) !== ws) { ws.close(1008, 'Connection superseded'); return; }
        lastSeen = Date.now();
        if(event.type==='mini.terminal.frame'){mini?.terminal.frame(event.payload,agentId);return;}
        if(event.type==='mini.packet'){
          if(!mini||!registry.list().some(agent=>agent.id===agentId&&agent.capabilities?.includes('mini.remote')))return;
          const packet=event.payload,key=packet.sessionId+':'+packet.sequence;
          // Duplicates/backoff must not consume the durable queue before its async drain.
          if(pendingMiniPackets.has(key)||!miniFailures.shouldAttempt(agentId,packet.sessionId))return;
          if(pendingEvents>=100){ws.close(1013,'Persistence backpressure');return;}pendingEvents++;pendingMiniPackets.add(key);
          durableEvents=durableEvents.then(async()=>{
            if(!miniFailures.shouldAttempt(agentId,packet.sessionId))return;
            await mini.accept(packet,agentId);miniFailures.success(agentId,packet.sessionId);
          }).catch(error=>{
            miniFailures.failure(agentId,packet.sessionId,error);const code=miniFailureCode(error);
            if(sockets.get(agentId)===ws&&(code==='UNKNOWN_SESSION'||code==='WORKSPACE_MISMATCH')&&registry.list().some(agent=>agent.id===agentId&&agent.capabilities?.includes('mini.delivery-recovery')))
              send(agentId,{version:1,messageId:randomUUID(),agentId,timestamp:new Date().toISOString(),type:'mini.reject',payload:{sessionId:packet.sessionId,sequence:packet.sequence,code}});
          }).finally(()=>{pendingEvents--;pendingMiniPackets.delete(key);});return;
        }
        if(event.type==='credential.result'){if(agentId===config.AGENT_ID)credentials?.result(event.payload);return;}
        if(event.type==='codex.auth.progress'||event.type==='codex.auth.snapshot'||event.type==='codex.auth.challenge'){
          if(!agentAuth||!registry.list().some(agent=>agent.id===agentId&&agent.capabilities?.includes('codex.auth')))return;
          if(pendingEvents>=100){ws.close(1013,'Persistence backpressure');return;}pendingEvents++;
          durableEvents=durableEvents.then(async()=>{
            if(ws.readyState!==WebSocket.OPEN||sockets.get(agentId)!==ws)return;
            if(event.type==='codex.auth.progress'){
              if(await agentAuth.progress(event.payload))send(agentId,{version:1,messageId:randomUUID(),agentId,timestamp:new Date().toISOString(),type:'codex.auth.ack',payload:{operationId:event.payload.command.id,sequence:event.payload.sequence}});
            }else if(event.type==='codex.auth.snapshot')await agentAuth.snapshot(event.payload.state,event.payload.notFound,Date.parse(event.timestamp));
            else await agentAuth.acceptChallenge(event.payload);
          }).catch(()=>app.log.error('Codex auth event not acknowledged; raw payload omitted')).finally(()=>{pendingEvents--;});
        }else if (event.type === 'script.telemetry') {
          if (registry.list().some(agent => agent.id === agentId && agent.capabilities?.includes('script.telemetry'))) telemetryServices.get(agentId)?.accept(event.payload);
        } else if (event.type === 'script.registry' || event.type === 'task.event' || event.type === 'registry.result') {
          if (!agentTasks) return;
          if (!registry.list().some(agent => agent.id === agentId && agent.capabilities?.includes('script.control'))) {
            ws.close(1008,'Script capability not registered'); return;
          }
          if (pendingEvents >= 100) { ws.close(1013,'Persistence backpressure'); return; }
          pendingEvents++;
          durableEvents = durableEvents.then(async () => {
            if (ws.readyState !== WebSocket.OPEN || sockets.get(agentId) !== ws) return;
            if (event.type === 'script.registry') await agentTasks.register(event.payload);
            else if (event.type === 'registry.result') await registryServices.get(agentId)?.result(event.payload);
            else if (await agentTasks.event(event.payload)) {
              if (ws.readyState === WebSocket.OPEN) send(agentId, { version: 1,messageId: randomUUID(),agentId,
                timestamp: new Date().toISOString(),type: 'event.ack',payload: { eventId: event.payload.eventId } });
            }
          }).catch(() => app.log.error({ agentId },'Task persistence failed; event not acknowledged'))
            .finally(() => { pendingEvents--; });
        } else if (event.type === 'codex.usage.result') {
          usage.accept(agentId, event.payload.requestId, event.payload.result);
        } else {
          registry.observe(agentId, event.payload.metrics, lastSeen);
          if (event.type === 'agent.register') registry.setCapabilities(agentId, event.payload.capabilities);
          else void agentTasks?.heartbeat().catch(() => app.log.warn('Agent heartbeat metadata could not be persisted'));
        }
      });
      ws.on('close', code => {
        clearTimeout(registrationTimeout);
        clearInterval(watchdog);
        if (sockets.get(agentId) === ws) {
          mini?.terminal.disconnect(agentId);sockets.delete(agentId);
          registry.disconnect(agentId);
          agentAuth?.disconnect();
          usage.disconnect(agentId);
          void agentTasks?.disconnect().catch(() => app.log.error('Could not persist disconnected task state'));
          app.log.info({ agentId,code }, 'Agent disconnected');
        }
      });
    });
  });

  // Upgraded sockets must be drained before HTTP close waits for connections.
  app.addHook('preClose',async()=>{mini?.terminal.drain();for(const ws of wss.clients)ws.terminate();});
  app.addHook('onClose', async () => {
    workspaces.close();usage.close();credentials?.close();inspection?.close();
    clearInterval(taskTimer);
    clearInterval(registryTimer);
    clearInterval(authTimer);await authGroups?.close();await Promise.all([...authServices.values()].map(service=>service.close()));
    await Promise.all([...registryServices.values()].map(service=>service.close()));
    await Promise.all([...taskServices.values()].map(service=>service.close()));
    for (const ws of wss.clients) ws.terminate();
    await new Promise<void>(resolve => wss.close(() => resolve()));
  });
  return { app, registry, usage, tasks,registryManagement,telemetry,codexAuth,authGroups,inspection,credentials };
}
