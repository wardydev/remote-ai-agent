import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { CodexAuthChallenge, CodexAuthState } from '../packages/protocol/src/index.js';
import { CodexAuthService } from '../apps/controller/src/codex-auth-service.js';
import type { AuthStore, AuthOperationRecord } from '../apps/controller/src/codex-auth-store.js';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import { UsageService } from '../apps/controller/src/usage.js';
function fixture() {
 const registry = new AgentRegistry(); registry.observe('rdp-01', { hostname: 'test', platform: 'win32', release: 'test', uptimeSeconds: 1, totalMemoryBytes: 100, freeMemoryBytes: 50 }); registry.setCapabilities('rdp-01', ['codex.auth']);
 const state: CodexAuthState = { generation: randomUUID(), status: 'signed_out', readiness: 'unchecked', checkedAt: new Date().toISOString() };
 const command = { id: randomUUID(), actorId: '123', action: 'connect' as const, expiresAt: new Date(Date.now() + 600000).toISOString() };
 const operation: AuthOperationRecord = { command, status: 'pending', sequence: 0, cancelRequested: false, createdAt: Date.now() };
 const current = { state, activeOperationId: command.id as string | undefined };
 const store: AuthStore = {
  state: vi.fn(async () => current), operations: vi.fn(async () => [operation]), get: vi.fn(async (_agent, actor, id) => actor === '123' && id === command.id ? operation : undefined),
  create: vi.fn(async () => operation), claim: vi.fn(async () => { if (operation.status !== 'pending') return; operation.status = 'preparing'; return command; }),
  deliveryUnknown: vi.fn(async () => { operation.status = 'unknown'; }), progress: vi.fn(async () => true), snapshot: vi.fn(async () => {}), cancel: vi.fn(async () => true),
 };
 const send = vi.fn((_id: string, _message: object) => true); const usage = new UsageService(registry, send);
 const service = new CodexAuthService(store, registry, 'rdp-01', '123', send, usage);
 const challenge: CodexAuthChallenge = { operationId: command.id, actorId: '123', generation: state.generation, expiresAt: command.expiresAt, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'TEST-CODE' };
 return { registry, store, current, operation, command, challenge, service, send, usage };
}
describe('Codex authentication controller coordination', () => {
 it('never redispatches a claimed mutation after a lost send or Controller restart', async () => {
  const f = fixture(); f.send.mockReturnValue(false); await f.service.tick(); await f.service.tick();
  expect(f.store.deliveryUnknown).toHaveBeenCalledWith('rdp-01', f.command.id);
  const restarted = new CodexAuthService(f.store, f.registry, 'rdp-01', '123', f.send, f.usage); await restarted.tick();
  expect(f.send.mock.calls.filter(([, message]) => (message as any).type === 'codex.auth.command')).toHaveLength(1);
  expect(f.send.mock.calls.some(([, message]) => (message as any).type === 'codex.auth.sync')).toBe(true);
  await f.service.close(); await restarted.close(); f.usage.close();
 });
 it('keeps the device challenge transient, owner scoped and absent from bootstrap metadata', async () => {
  const f = fixture(); f.operation.status = 'waiting_user';
  await f.service.acceptChallenge({ ...f.challenge, actorId: '456' }); expect((await f.service.view(true))).not.toHaveProperty('challenge');
  await f.service.acceptChallenge(f.challenge);
  expect((await f.service.view(true))).toHaveProperty('challenge.userCode', 'TEST-CODE');
  expect(JSON.stringify(await f.service.view())).not.toContain('TEST-CODE'); expect(f.store.create).not.toHaveBeenCalled();
  f.service.disconnect(); expect(await f.service.view(true)).not.toHaveProperty('challenge'); await f.service.close(); f.usage.close();
 });
 it('requires explicit switch/logout confirmation and refuses offline or legacy Agents', async () => {
  const f = fixture(); await expect(f.service.request(randomUUID(), 'switch')).rejects.toThrow('CONFIRMATION_REQUIRED');
  await f.service.request(randomUUID(), 'switch', true); expect(f.store.create).toHaveBeenCalled();
  f.registry.setCapabilities('rdp-01', ['script.control']); await expect(f.service.request(randomUUID(), 'connect')).rejects.toThrow('CODEX_AUTH_UNAVAILABLE');
  f.registry.disconnect('rdp-01'); expect((await f.service.view()).available).toBe(false); await f.service.close(); f.usage.close();
 });
 it('cancels in the authenticated owner scope and removes displayed codes immediately', async () => {
  const f = fixture(); f.operation.status = 'waiting_user'; await f.service.acceptChallenge(f.challenge);
  await f.service.cancel(f.command.id); expect(f.store.cancel).toHaveBeenCalledWith('rdp-01', '123', f.command.id);
  expect(await f.service.view(true)).not.toHaveProperty('challenge');
  expect(await f.service.progress({ command: { ...f.command, actorId: '456' }, sequence: 1, status: 'failed', code: 'LOGIN_FAILED', state: f.current.state, observedAt: new Date().toISOString() })).toBe(false);
  expect(f.store.progress).not.toHaveBeenCalled(); await f.service.close(); f.usage.close();
 });
});
