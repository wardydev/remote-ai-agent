import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { agentEventSchema, MAX_PAYLOAD_BYTES, OFFLINE_MS } from '@remote/protocol';
import Fastify from 'fastify';
import { WebSocket, WebSocketServer } from 'ws';
import type { ControllerConfig } from './config.js';
import { AgentRegistry } from './agents.js';
import { UsageService } from './usage.js';

export function validAgentCredentials(expectedId: string, expectedToken: string, id: string | undefined, authorization: string | undefined): boolean {
  if (id !== expectedId || !authorization?.startsWith('Bearer ')) return false;
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(authorization.slice(7)), hash(expectedToken));
}

export function createController(config: ControllerConfig) {
  const app = Fastify({ logger: {
    level: config.LOG_LEVEL,
    redact: ['req.headers.authorization', 'req.headers.cookie', 'token', 'password'],
  }, disableRequestLogging: true, bodyLimit: MAX_PAYLOAD_BYTES });
  const registry = new AgentRegistry();
  const sockets = new Map<string, WebSocket>();
  const usage = new UsageService(registry, (id, message) => {
    const ws = sockets.get(id);
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try { ws.send(JSON.stringify(message)); return true; }
    catch { return false; }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES, perMessageDeflate: false });

  // Deliberately contains no registry, credentials, or machine metrics.
  app.get('/health', async () => ({ status: 'ok', phase: 'foundation', protocolVersion: 1 }));

  app.server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {});
    const idHeader = request.headers['x-agent-id'];
    const id = typeof idHeader === 'string' ? idHeader : undefined;
    if (request.url !== '/agent' || !validAgentCredentials(config.AGENT_ID, config.AGENT_TOKEN, id, request.headers.authorization)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, ws => {
      const agentId = config.AGENT_ID;
      let registered = false;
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
        if (event.type === 'agent.register') {
          if (registered) { ws.close(1008, 'Already registered'); return; }
          registered = true;
          clearTimeout(registrationTimeout);
          const previous = sockets.get(agentId);
          if (previous) usage.disconnect(agentId);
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
        if (event.type === 'codex.usage.result') {
          usage.accept(agentId, event.payload.requestId, event.payload.result);
        } else {
          registry.observe(agentId, event.payload.metrics, lastSeen);
          if (event.type === 'agent.register') registry.setCapabilities(agentId, event.payload.capabilities);
        }
      });
      ws.on('close', () => {
        clearTimeout(registrationTimeout);
        clearInterval(watchdog);
        if (sockets.get(agentId) === ws) {
          sockets.delete(agentId);
          registry.disconnect(agentId);
          usage.disconnect(agentId);
          app.log.info({ agentId }, 'Agent disconnected');
        }
      });
    });
  });

  app.addHook('onClose', async () => {
    usage.close();
    for (const ws of wss.clients) ws.terminate();
    await new Promise<void>(resolve => wss.close(() => resolve()));
  });
  return { app, registry, usage };
}
