import {AuthRpcError} from './codex-auth-rpc.js';
import {ManagedProcesses} from './managed-process.js';
import {startBackendBridge} from './backend-bridge.js';
import {WorkspaceManager} from './workspace-manager.js';
import { MiniRuntime } from './mini-runtime.js';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { StreamSender, controllerEventSchema, HEARTBEAT_MS, MAX_PAYLOAD_BYTES, OFFLINE_MS, usageResultSchema, type UsageResult, type SystemMetrics } from '@remote/protocol';
import pino from 'pino';
import { WebSocket } from 'ws';
import type { AgentConfig } from './config.js';
import { readCodexUsage } from './codex-usage.js';
import { AgentTaskRuntime } from './task-runtime.js';
import path from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export function readMetrics(): SystemMetrics {
  return {
    hostname: os.hostname(), platform: os.platform(), release: os.release(),
    uptimeSeconds: os.uptime(), totalMemoryBytes: os.totalmem(), freeMemoryBytes: os.freemem(),
  };
}

export function startAgent(config: AgentConfig, options: {
  readUsage?: (signal: AbortSignal) => Promise<UsageResult>;
} = {}) {
  const logger = pino({ level: config.LOG_LEVEL });
  let mini: MiniRuntime | undefined;
  let activeUsage:AbortController|undefined;const usageChildren=new Set<ChildProcessWithoutNullStreams>();
  async function quiesceUsage():Promise<boolean>{
    if(mini)try{await mini.parkForAuth();}catch(error){const code=error instanceof Error?error.message:'';throw new AuthRpcError(['AUTH_SESSION_ACTIVE','AUTH_APPROVAL_PENDING','AUTH_TERMINAL_OPEN','AUTH_SESSION_UNCERTAIN'].includes(code)?code as 'AUTH_SESSION_ACTIVE'|'AUTH_APPROVAL_PENDING'|'AUTH_TERMINAL_OPEN'|'AUTH_SESSION_UNCERTAIN':'AUTH_SESSION_UNCERTAIN');}
    activeUsage?.abort();const deadline=Date.now()+2500;while((activeUsage||usageChildren.size)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));return !activeUsage&&!usageChildren.size;}
  const oneShotEnabled=config.ONE_SHOT_ENABLED==='true'||(config.ONE_SHOT_ENABLED==='auto'&&config.CODEX_AUTH_ENABLED==='true'&&config.SCRIPT_CONTROL_ENABLED==='true');
  const codingEnabled = config.CODING_ENABLED==='true'||(config.CODING_ENABLED==='auto'&&config.CODEX_AUTH_ENABLED==='true'&&config.SCRIPT_CONTROL_ENABLED==='true');
  const testingEnabled = config.SERVICE_TESTING_ENABLED==='true'||(config.SERVICE_TESTING_ENABLED==='auto'&&config.SCRIPT_CONTROL_ENABLED==='true');
  const tasks = config.SCRIPT_CONTROL_ENABLED === 'true'
    ? new AgentTaskRuntime(path.resolve(config.AGENT_DATA_DIR!), path.resolve(config.SCRIPT_REGISTRY_FILE!), config.AGENT_TOKEN,config.CODEX_EXECUTABLE,{enabled:config.CODEX_AUTH_ENABLED==='true',agentId:config.AGENT_ID,quiesceUsage,codingEnabled:codingEnabled,testingEnabled:testingEnabled,oneShotEnabled}) : undefined;
  if(tasks&&config.REMOTE_CODEX_ENABLED==='true')mini=new MiniRuntime(tasks.registry,tasks.ledger,path.resolve(config.AGENT_DATA_DIR!),config.CODEX_EXECUTABLE,config.REMOTE_TERMINAL_ENABLED==='true',()=>!tasks.auth?.blocksAnalysis());
  const workspaces=tasks&&config.WORKSPACE_MANAGEMENT_ENABLED==='true'?new WorkspaceManager(tasks.registry,tasks.ledger,tasks.vault,config.WORKSPACE_ROOT!,{cloudpanel:config.CLOUDPANEL_ENABLED==='true',clpctl:config.CLOUDPANEL_EXECUTABLE,allowedRoots:JSON.parse(config.WORKSPACE_ALLOWED_ROOTS)}):undefined;
  if(workspaces)workspaces.processes=new ManagedProcesses(tasks!.registry,tasks!.ledger,path.resolve(config.AGENT_DATA_DIR!));
  if(mini){mini.maxLiveSessions=config.REMOTE_MAX_LIVE_SESSIONS;if(workspaces)mini.workspaces=workspaces;}
  const backendBridge=workspaces&&config.BACKEND_MCP_ENABLED!=='false'?startBackendBridge(tasks!.registry,workspaces,path.resolve(config.AGENT_DATA_DIR!),'1').catch(()=>{logger.warn('Backend MCP bridge unavailable; check Agent private storage and loopback access');return undefined;}):Promise.resolve(undefined);
  if(tasks)tasks.remoteBusy=()=>mini?.busy()??false;
  let stopped = false;
  let failures = 0;
  let socket: WebSocket | undefined;
  let terminalTransportReady=false;
  const terminalSenders=new Map<string,StreamSender>(),terminalFaults=new Set<string>();
  if(mini)mini.terminalSink=payload=>{
    if(!terminalTransportReady||socket?.readyState!==WebSocket.OPEN||terminalFaults.has(payload.connectionId))return;
    let sender=terminalSenders.get(payload.connectionId);
    if(!sender){
      sender=new StreamSender(()=>socket,fault=>{
        terminalFaults.add(payload.connectionId);mini?.dropTerminalViewer(payload.connectionId);
        logger.warn({stage:'TERMINAL_AGENT_SEND',reason:fault.reason,queuedBytes:fault.queuedBytes,bufferedBytes:fault.bufferedBytes,sessionId:payload.sessionId},'Terminal channel paused too long; no input replayed');
        try{if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'mini.terminal.frame',payload:{connectionId:payload.connectionId,sessionId:payload.sessionId,type:'error',code:'TERMINAL_AGENT_'+fault.reason}}));}catch{/* Transport reconnection handles the closed socket. */}
      });terminalSenders.set(payload.connectionId,sender);
    }
    sender.enqueue({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'mini.terminal.frame',payload},{urgent:payload.type==='ack'});
  };
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let watchdog: ReturnType<typeof setInterval> | undefined;

  function connect() {
    if (stopped) return;
    const ws = new WebSocket(config.CONTROLLER_URL, {
      headers: { Authorization: `Bearer ${config.AGENT_TOKEN}`, 'X-Agent-Id': config.AGENT_ID },
      handshakeTimeout: 10_000, maxPayload: MAX_PAYLOAD_BYTES, perMessageDeflate: false,
    });
    socket = ws;terminalTransportReady=false;
    let registered = false;
    const usageRequests = new Set<string>();
    let lastPong = Date.now();
    let reporting = false; let lastReport = 0;
    const publishRegistry = () => {
      if (tasks && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ version: 1,messageId: randomUUID(),agentId: config.AGENT_ID,
        timestamp: new Date().toISOString(),type: 'script.registry',payload: tasks.registry.snapshot }));
    };
    if(workspaces)workspaces.changed=publishRegistry;
    const flushTasks = () => {
      if (registered && tasks && ws.readyState === WebSocket.OPEN) for (const payload of tasks.events()) {
        if (ws.bufferedAmount > MAX_PAYLOAD_BYTES*8) break;
        ws.send(JSON.stringify({ version: 1,messageId: randomUUID(),agentId: config.AGENT_ID,
          timestamp: new Date().toISOString(),type: 'task.event',payload }));
      }
      if(registered&&tasks?.auth&&ws.readyState===WebSocket.OPEN){
        for(const payload of tasks.ledger.authOutbox()){if(ws.bufferedAmount>MAX_PAYLOAD_BYTES*8)break;ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'codex.auth.progress',payload}));}
        const offer=tasks.auth.transferOffer();if(offer)ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'codex.auth.transfer.offer',payload:offer}));
        for(const payload of tasks.auth.transferBundles()){if(ws.bufferedAmount>MAX_PAYLOAD_BYTES*8)break;ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'codex.auth.transfer.bundle',payload}));}
        const challenge=tasks.auth.challenge();if(challenge)ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'codex.auth.challenge',payload:challenge}));
      }
    };
    const miniTimer=setInterval(()=>{if(!registered||!mini||ws.readyState!==WebSocket.OPEN)return;try{for(const payload of mini.packets()){if(ws.bufferedAmount>MAX_PAYLOAD_BYTES*8)break;ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'mini.packet',payload}));}}catch{logger.warn('Mini App journal unavailable');}},250);
    const taskTimer = setInterval(() => { try {
      if (tasks && !tasks.healthy()) throw new Error('Task runtime stopped');
      flushTasks(); tasks?.maintain();
      if (registered && tasks && !reporting && Date.now()-lastReport >= 10_000) {
        reporting = true; lastReport = Date.now();
        void tasks.telemetry().then(report => {
          if (stopped || ws.readyState !== WebSocket.OPEN) return;
          for (let offset=0;offset<report.scripts.length;offset+=16) ws.send(JSON.stringify({ version: 1,messageId: randomUUID(),agentId: config.AGENT_ID,
            timestamp: new Date().toISOString(),type: 'script.telemetry',payload: { ...report,scripts: report.scripts.slice(offset,offset+16).map(item => ({ ...item,result: { ...item.result,text: item.result.text?.slice(0,180) } })) } }));
        }).catch(() => logger.warn('Script observation unavailable')).finally(() => { reporting = false; });
      }
    } catch { logger.error('Task ledger or log maintenance failed; stopping Agent'); stopAgent(); } },5000);
    const registrationTimer = setTimeout(() => ws.terminate(), 15_000);
    function send(type: 'agent.register' | 'agent.heartbeat') {
      if (ws.readyState !== WebSocket.OPEN) return;
      const payload = type === 'agent.register'
        ? { agentVersion: '0.1.0', metrics: readMetrics(), capabilities: ['system.status', ...(config.CODEX_USAGE_ENABLED === 'true' ? ['codex.usage'] : []), ...(tasks ? ['script.control','script.telemetry','project.inspect',...(config.REGISTRY_MANAGEMENT_ENABLED === 'true' ? ['registry.write'] : []),...(tasks.auth?['codex.auth','codex.auth.transfer']:[]),...(workspaces?['workspace.manage']:[]),...(mini?['mini.remote','mini.sessions','mini.delivery-recovery',...(config.REMOTE_TERMINAL_ENABLED==='true'?['mini.terminal']:[])]:[]),...(oneShotEnabled?['script.oneshot']:[]),...(codingEnabled?['code.workflow']:[]),...(testingEnabled?['service.testing']:[])] : [])] }
        : { metrics: readMetrics() };
      ws.send(JSON.stringify({ version: 1, messageId: randomUUID(), agentId: config.AGENT_ID,
        timestamp: new Date().toISOString(), type, payload }));
    }
    ws.on('open', () => send('agent.register'));
    ws.on('pong', () => { lastPong = Date.now(); });
    ws.on('message', (data, isBinary) => {
      let input: unknown;
      try { input = isBinary ? undefined : JSON.parse(data.toString()); } catch { input = undefined; }
      const parsed = controllerEventSchema.safeParse(input);
      if (!parsed.success || parsed.data.agentId !== config.AGENT_ID
        || Math.abs(Date.now() - Date.parse(parsed.data.timestamp)) > 120_000) {
        ws.close(1008, 'Invalid controller event'); return;
      }
      const event = parsed.data;
      if(event.type==='workspace.request'){if(!registered||!workspaces)return;void workspaces.execute(event.payload,stage=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'workspace.progress',payload:{id:event.payload.id,stage}}));}).then(payload=>{publishRegistry();if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'workspace.result',payload}));}).catch(()=>logger.warn('Workspace operation interrupted; no retry'));return;}
      if(event.type==='mini.terminal.request'){if(['detach','close'].includes(event.payload.action)){terminalSenders.get(event.payload.connectionId)?.stop();terminalSenders.delete(event.payload.connectionId);terminalFaults.delete(event.payload.connectionId);}if(registered&&mini)void mini.terminal(event.payload).catch(()=>logger.warn('Realtime terminal request unavailable'));return;}
      if(event.type==='mini.command'){if(registered&&mini)void mini.execute(event.payload).catch(()=>logger.warn('Mini App command interrupted; no automatic replay'));return;}
      if(event.type==='mini.reject'){try{if(registered&&mini?.rejectDelivery(event.payload))logger.warn({sessionId:event.payload.sessionId,code:event.payload.code},'Mini App delivery quarantined; local history retained');}catch{logger.warn('Mini App quarantine journal unavailable; local history retained');}return;}
      if(event.type==='mini.ack'){if(registered)mini?.ack(event.payload.sessionId,event.payload.sequence);return;}
      if(event.type==='inspection.request'){if(!registered||!tasks)return;void tasks.inspect(event.payload).then(payload=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'inspection.result',payload}));}).catch(()=>logger.warn('Inspection unavailable'));return;}
      if(event.type==='credential.request'){
        if(!registered||!tasks||!testingEnabled)return;
        const payload=event.payload;
        void (tasks.registry.project(payload.projectId)?tasks.vault.handle(payload):Promise.reject(new Error('INVALID'))).catch(()=>({id:payload.id,ok:false,code:'UNAVAILABLE',credentials:[]})).then(result=>{
          if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'credential.result',payload:result}));
        });return;
      }
      if(event.type==='codex.auth.transfer.deliver'||event.type==='codex.auth.transfer.release'){if(registered&&tasks?.auth){if(event.type==='codex.auth.transfer.deliver')tasks.auth.acceptTransfer(event.payload);else tasks.auth.releaseTransfer(event.payload.operationId);}return;}
      if(event.type==='codex.auth.command'||event.type==='codex.auth.sync'||event.type==='codex.auth.cancel'||event.type==='codex.auth.ack'){
        if(!registered||!tasks?.auth){ws.close(1008,'Codex authentication capability unavailable');return;}
        try{
      if(event.type==='codex.auth.command')tasks.auth.execute(event.payload);
          else if(event.type==='codex.auth.cancel')tasks.auth.cancel(event.payload.operationId,event.payload.actorId);
          else if(event.type==='codex.auth.ack')tasks.ledger.authAck(event.payload.operationId,event.payload.sequence);
          else void tasks.auth.recover().then(()=>{
            if(stopped||ws.readyState!==WebSocket.OPEN)return;
            const notFound:string[]=[];
            for(const id of event.payload.operationIds){const row=tasks.ledger.authOperation(id);if(!row)notFound.push(id);else if(row.progress.command.actorId===event.payload.actorId)ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'codex.auth.progress',payload:row.progress}));}
            ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'codex.auth.snapshot',payload:{state:tasks.auth!.state(),activeOperationId:tasks.auth!.activeId(),notFound}}));flushTasks();
          }).catch(()=>logger.warn('Codex authentication recovery could not verify local state'));
          flushTasks();
        }catch{logger.warn('Codex authentication journal unavailable; command not retried');}return;
      }
      if (event.type === 'registry.change') {
        if (!registered || !tasks) { ws.close(1008,'Register script control first'); return; }
        try {
          const result = config.REGISTRY_MANAGEMENT_ENABLED === 'true' ? tasks.change(event.payload)
            : { id: event.payload.id,status: 'rejected',code: 'DISABLED',configRevision: tasks.registry.snapshot.configRevision };
          publishRegistry();
          ws.send(JSON.stringify({ version: 1,messageId: randomUUID(),agentId: config.AGENT_ID,timestamp: new Date().toISOString(),type: 'registry.result',payload: result }));
        } catch { logger.warn('Registry change not acknowledged; durable request will be reconciled'); }
        return;
      }
      if (event.type === 'task.execute' || event.type === 'event.ack' || event.type === 'task.reconcile' || event.type === 'task.cancel') {
        if (!registered || !tasks) { ws.close(1008,'Task control not enabled'); return; }
        try {
          if (event.type === 'task.execute') tasks.execute(event.payload);
          else if (event.type === 'task.cancel') tasks.cancel(event.payload.taskId,event.payload.actorId);
          else if (event.type === 'event.ack') tasks.ack(event.payload.eventId);
          else void tasks.reconcile(event.payload.taskIds).catch(() => logger.warn('Reconciliation could not verify process state'));
        } catch { logger.warn('Task ledger operation failed; no action retried'); }
        flushTasks();
        return;
      }
      if (event.type === 'codex.usage.request') {
        if (!registered) { ws.close(1008, 'Register first'); return; }
        const expires = Date.parse(event.expiresAt);
        const generation=tasks?.auth?.state().generation;
        if (expires <= Date.now() || expires > Date.now() + 30_000 || usageRequests.has(event.payload.requestId)) return;
        usageRequests.add(event.payload.requestId);
        if (usageRequests.size > 128) usageRequests.delete(usageRequests.values().next().value!);
        const respond = (result: UsageResult) => {
          if (ws.readyState !== WebSocket.OPEN || stopped || Date.now() >= expires||generation!==tasks?.auth?.state().generation) return;
          ws.send(JSON.stringify({ version: 1, messageId: randomUUID(), agentId: config.AGENT_ID,
            timestamp: new Date().toISOString(), type: 'codex.usage.result',
            payload: { requestId: event.payload.requestId, result } }));
        };
        if (config.CODEX_USAGE_ENABLED !== 'true') { respond({ ok: false, code: 'DISABLED' }); return; }
        if(tasks?.auth?.busy()){respond({ok:false,code:'UNAVAILABLE'});return;}
        if (activeUsage) { respond({ ok: false, code: 'UNAVAILABLE' }); return; }
        const abort = new AbortController();
        activeUsage = abort;
        const read = options.readUsage
          ? options.readUsage(abort.signal)
          : readCodexUsage({ executable: config.CODEX_EXECUTABLE, timeoutMs: config.CODEX_USAGE_TIMEOUT_MS, signal: abort.signal,credentialStore:tasks?.auth?.credentialStore,
            onProcess:child=>{usageChildren.add(child);child.once('close',()=>usageChildren.delete(child));} });
        void read.then(value => {
          const safe = usageResultSchema.safeParse(value);
          respond(safe.success ? safe.data : { ok: false, code: 'INVALID_RESPONSE' });
        }).catch(() => respond({ ok: false, code: 'UNAVAILABLE' }))
          .finally(() => { if(activeUsage===abort)activeUsage = undefined; });
        return;
      }
      if (registered) { ws.close(1008, 'Already registered'); return; }
      registered = true;terminalTransportReady=true;
      failures = 0;
      clearTimeout(registrationTimer);
      logger.info({ agentId: config.AGENT_ID }, 'Agent connected and registered');
      if (tasks) {
        publishRegistry();
        flushTasks();
      }
      if(tasks?.auth)void tasks.auth.recover().then(()=>{
        if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({version:1,messageId:randomUUID(),agentId:config.AGENT_ID,timestamp:new Date().toISOString(),type:'codex.auth.snapshot',payload:{state:tasks.auth!.state(),activeOperationId:tasks.auth!.activeId(),notFound:[]}}));flushTasks();
      }).catch(()=>logger.warn('Codex authentication recovery requires local inspection'));
      heartbeatTimer = setInterval(() => send('agent.heartbeat'), HEARTBEAT_MS);
      watchdog = setInterval(() => {
        if (Date.now() - lastPong >= OFFLINE_MS) { ws.terminate(); return; }
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, HEARTBEAT_MS);
    });
    ws.on('error', () => logger.warn('Controller connection error; details omitted'));
    ws.on('close', code => {
      terminalTransportReady=false;mini?.disconnectTerminals();for(const sender of terminalSenders.values())sender.stop();terminalSenders.clear();terminalFaults.clear();
      activeUsage?.abort();
      clearTimeout(registrationTimer);
      clearInterval(heartbeatTimer);
      clearInterval(watchdog);
      clearInterval(taskTimer);clearInterval(miniTimer);
      if (stopped) return;
      const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(failures++, 5)) + Math.floor(Math.random() * 1_000);
      logger.warn({ code, delayMs }, 'Disconnected; reconnect scheduled');
      retryTimer = setTimeout(connect, delayMs);
    });
  }
  connect();
  function stopAgent() {
      if(stopped)return;
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(heartbeatTimer);
      clearInterval(watchdog);
      for(const sender of terminalSenders.values())sender.stop();terminalSenders.clear();
      socket?.terminate();
      void backendBridge.then(async bridge=>{await bridge?.close();await mini?.close();}).finally(()=>tasks?.stop());
      activeUsage?.abort();
  }
  return {stop:stopAgent};
}
