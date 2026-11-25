import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { agentEventSchema, controllerUrlSchema, isOwnerPrivateChat } from '../packages/protocol/src/index.js';
import { controllerConfigSchema } from '../apps/controller/src/config.js';
import { validAgentCredentials } from '../apps/controller/src/server.js';
import { AgentRegistry } from '../apps/controller/src/agents.js';

const metrics = { hostname: 'test', platform: 'win32', release: 'test', uptimeSeconds: 10, totalMemoryBytes: 100, freeMemoryBytes: 50 };
const token = 'a'.repeat(64);
describe('authorization boundaries', () => {
  it('accepts only the numeric owner in a private chat', () => {
    expect(isOwnerPrivateChat(123, 123, 'private')).toBe(true);
    expect(isOwnerPrivateChat(123, 456, 'private')).toBe(false);
    expect(isOwnerPrivateChat(123, 123, 'group')).toBe(false);
    expect(isOwnerPrivateChat(123, undefined, 'private')).toBe(false);
  });
  it('binds a token to its registered agent ID', () => {
    expect(validAgentCredentials('rdp-01', token, 'rdp-01', `Bearer ${token}`)).toBe(true);
    expect(validAgentCredentials('rdp-01', token, 'rdp-02', `Bearer ${token}`)).toBe(false);
    expect(validAgentCredentials('rdp-01', token, 'rdp-01', 'Bearer wrong')).toBe(false);
    expect(validAgentCredentials('rdp-01', token, 'rdp-01', undefined)).toBe(false);
  });
  it('requires secure remote transport and prevents credential-bearing URLs', () => {
    for (const value of ['ws://example.com/agent', 'https://example.com/agent', 'wss://user:pass@example.com/agent', 'wss://example.com/agent?token=secret']) {
      expect(controllerUrlSchema.safeParse(value).success).toBe(false);
    }
    expect(controllerUrlSchema.safeParse('wss://test.ngrok-free.app/agent').success).toBe(true);
    expect(controllerUrlSchema.safeParse('ws://127.0.0.1:3000/agent').success).toBe(true);
  });
  it('refuses placeholder tokens and missing Telegram owner configuration', () => {
    expect(controllerConfigSchema.safeParse({ AGENT_ID: 'rdp-01', AGENT_TOKEN: 'replace-with-at-least-32-random-characters' }).success).toBe(false);
    expect(controllerConfigSchema.safeParse({ AGENT_ID: 'rdp-01', AGENT_TOKEN: token, TELEGRAM_ENABLED: 'true' }).success).toBe(false);
  });
  it('has no shell or task execution event in the Phase 0 protocol', () => {
    expect(agentEventSchema.safeParse({ version: 1, messageId: randomUUID(), agentId: 'rdp-01', timestamp: new Date().toISOString(), type: 'task.execute', payload: { command: 'anything' } }).success).toBe(false);
  });
  it('reports stale presence as unreachable while retaining the last observation', () => {
    const registry = new AgentRegistry();
    registry.observe('rdp-01', metrics, 0);
    expect(registry.list(44_999)[0]?.online).toBe(true);
    expect(registry.list(45_000)[0]?.online).toBe(false);
    registry.disconnect('rdp-01');
    expect(registry.list(1)[0]?.online).toBe(false);
    expect(registry.list(1)[0]?.metrics).toEqual(metrics);
  });
});
