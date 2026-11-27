import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { controllerEventSchema, HEARTBEAT_MS, MAX_PAYLOAD_BYTES, OFFLINE_MS, usageResultSchema, type UsageResult, type SystemMetrics } from '@remote/protocol';
import pino from 'pino';
import { WebSocket } from 'ws';
import type { AgentConfig } from './config.js';
import { readCodexUsage } from './codex-usage.js';
import { AgentTaskRuntime } from './task-runtime.js';
import path from 'node:path';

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
  const tasks = config.SCRIPT_CONTROL_ENABLED === 'true'
    ? new AgentTaskRuntime(path.resolve(config.AGENT_DATA_DIR!), path.resolve(config.SCRIPT_REGISTRY_FILE!), config.AGENT_TOKEN,config.CODEX_EXECUTABLE) : undefined;
  let stopped = false;
  let failures = 0;
  let socket: WebSocket | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let watchdog: ReturnType<typeof setInterval> | undefined;

  function connect() {
    if (stopped) return;
    const ws = new WebSocket(config.CONTROLLER_URL, {
      headers: { Authorization: `Bearer ${config.AGENT_TOKEN}`, 'X-Agent-Id': config.AGENT_ID },
      handshakeTimeout: 10_000, maxPayload: MAX_PAYLOAD_BYTES, perMessageDeflate: false,
    });
    socket = ws;
    let registered = false;
    let activeUsage: AbortController | undefined;
    const usageRequests = new Set<string>();
    let lastPong = Date.now();
    let reporting = false; let lastReport = 0;
    const publishRegistry = () => {
      if (tasks && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ version: 1,messageId: randomUUID(),agentId: config.AGENT_ID,
        timestamp: new Date().toISOString(),type: 'script.registry',payload: tasks.registry.snapshot }));
    };
    const flushTasks = () => {
      if (registered && tasks && ws.readyState === WebSocket.OPEN) for (const payload of tasks.events()) {
        if (ws.bufferedAmount > MAX_PAYLOAD_BYTES*8) break;
        ws.send(JSON.stringify({ version: 1,messageId: randomUUID(),agentId: config.AGENT_ID,
          timestamp: new Date().toISOString(),type: 'task.event',payload }));
      }
    };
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
    } catch { logger.error('Task ledger or log maintenance failed; stopping Agent'); stopped = true; ws.terminate(); tasks?.stop(); } },5000);
    const registrationTimer = setTimeout(() => ws.terminate(), 15_000);
    function send(type: 'agent.register' | 'agent.heartbeat') {
      if (ws.readyState !== WebSocket.OPEN) return;
      const payload = type === 'agent.register'
        ? { agentVersion: '0.1.0', metrics: readMetrics(), capabilities: ['system.status', ...(config.CODEX_USAGE_ENABLED === 'true' ? ['codex.usage'] : []), ...(tasks ? ['script.control','script.telemetry',...(config.REGISTRY_MANAGEMENT_ENABLED === 'true' ? ['registry.write'] : [])] : [])] }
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
        if (expires <= Date.now() || expires > Date.now() + 30_000 || usageRequests.has(event.payload.requestId)) return;
        usageRequests.add(event.payload.requestId);
        if (usageRequests.size > 128) usageRequests.delete(usageRequests.values().next().value!);
        const respond = (result: UsageResult) => {
          if (ws.readyState !== WebSocket.OPEN || stopped || Date.now() >= expires) return;
          ws.send(JSON.stringify({ version: 1, messageId: randomUUID(), agentId: config.AGENT_ID,
            timestamp: new Date().toISOString(), type: 'codex.usage.result',
            payload: { requestId: event.payload.requestId, result } }));
        };
        if (config.CODEX_USAGE_ENABLED !== 'true') { respond({ ok: false, code: 'DISABLED' }); return; }
        if (activeUsage) { respond({ ok: false, code: 'UNAVAILABLE' }); return; }
        const abort = new AbortController();
        activeUsage = abort;
        const read = options.readUsage
          ? options.readUsage(abort.signal)
          : readCodexUsage({ executable: config.CODEX_EXECUTABLE, timeoutMs: config.CODEX_USAGE_TIMEOUT_MS, signal: abort.signal });
        void read.then(value => {
          const safe = usageResultSchema.safeParse(value);
          respond(safe.success ? safe.data : { ok: false, code: 'INVALID_RESPONSE' });
        }).catch(() => respond({ ok: false, code: 'UNAVAILABLE' }))
          .finally(() => { activeUsage = undefined; });
        return;
      }
      if (registered) { ws.close(1008, 'Already registered'); return; }
      registered = true;
      failures = 0;
      clearTimeout(registrationTimer);
      logger.info({ agentId: config.AGENT_ID }, 'Agent connected and registered');
      if (tasks) {
        publishRegistry();
        flushTasks();
      }
      heartbeatTimer = setInterval(() => send('agent.heartbeat'), HEARTBEAT_MS);
      watchdog = setInterval(() => {
        if (Date.now() - lastPong >= OFFLINE_MS) { ws.terminate(); return; }
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, HEARTBEAT_MS);
    });
    ws.on('error', () => logger.warn('Controller connection error; details omitted'));
    ws.on('close', code => {
      activeUsage?.abort();
      clearTimeout(registrationTimer);
      clearInterval(heartbeatTimer);
      clearInterval(watchdog);
      clearInterval(taskTimer);
      if (stopped) return;
      const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(failures++, 5)) + Math.floor(Math.random() * 1_000);
      logger.warn({ code, delayMs }, 'Disconnected; reconnect scheduled');
      retryTimer = setTimeout(connect, delayMs);
    });
  }
  connect();
  return {
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(heartbeatTimer);
      clearInterval(watchdog);
      socket?.terminate();
      tasks?.stop();
    },
  };
}
