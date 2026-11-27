import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { controllerConfigSchema } from '../apps/controller/src/config.js';
import { createController } from '../apps/controller/src/server.js';
import { startAgent } from '../apps/agent/src/client.js';
import { agentConfigSchema } from '../apps/agent/src/config.js';
import type { TaskStore } from '../apps/controller/src/task-store.js';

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
