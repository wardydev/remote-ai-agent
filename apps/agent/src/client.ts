import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { controllerEventSchema, HEARTBEAT_MS, MAX_PAYLOAD_BYTES, OFFLINE_MS, type SystemMetrics } from '@remote/protocol';
import pino from 'pino';
import { WebSocket } from 'ws';
import type { AgentConfig } from './config.js';

export function readMetrics(): SystemMetrics {
  return {
    hostname: os.hostname(), platform: os.platform(), release: os.release(),
    uptimeSeconds: os.uptime(), totalMemoryBytes: os.totalmem(), freeMemoryBytes: os.freemem(),
  };
}

export function startAgent(config: AgentConfig) {
  const logger = pino({ level: config.LOG_LEVEL });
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
    let lastPong = Date.now();
    const registrationTimer = setTimeout(() => ws.terminate(), 15_000);
    function send(type: 'agent.register' | 'agent.heartbeat') {
      if (ws.readyState !== WebSocket.OPEN) return;
      const payload = type === 'agent.register'
        ? { agentVersion: '0.1.0', metrics: readMetrics(), capabilities: ['system.status'] }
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
      if (!parsed.success || parsed.data.agentId !== config.AGENT_ID || registered
        || Math.abs(Date.now() - Date.parse(parsed.data.timestamp)) > 120_000) {
        ws.close(1008, 'Invalid controller event'); return;
      }
      registered = true;
      failures = 0;
      clearTimeout(registrationTimer);
      logger.info({ agentId: config.AGENT_ID }, 'Agent connected and registered');
      heartbeatTimer = setInterval(() => send('agent.heartbeat'), HEARTBEAT_MS);
      watchdog = setInterval(() => {
        if (Date.now() - lastPong >= OFFLINE_MS) { ws.terminate(); return; }
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, HEARTBEAT_MS);
    });
    ws.on('error', () => logger.warn('Controller connection error; details omitted'));
    ws.on('close', code => {
      clearTimeout(registrationTimer);
      clearInterval(heartbeatTimer);
      clearInterval(watchdog);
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
    },
  };
}
