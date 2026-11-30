import { afterEach, describe, expect, it, vi } from 'vitest';
import { codexUsageSchema } from '../packages/protocol/src/index.js';
import { normalizeUsage } from '../apps/agent/src/codex-usage.js';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import { UsageService } from '../apps/controller/src/usage.js';
import { formatUsage } from '../apps/controller/src/usage-format.js';

const metrics = { hostname: 'test', platform: 'win32', release: 'test', uptimeSeconds: 10, totalMemoryBytes: 100, freeMemoryBytes: 50 };
const account = { account: { type: 'chatgpt', planType: 'plus', email: 'do-not-forward@example.test', accessToken: 'secret' } };
const window = { usedPercent: 8, windowDurationMins: 300, resetsAt: 1795699000 };
function sample() {
  return codexUsageSchema.parse({ fetchedAt: new Date().toISOString(), plan: 'plus', buckets: [
    { id: 'codex', primary: window, secondary: { ...window, usedPercent: 42, windowDurationMins: 10080 } },
  ] });
}
afterEach(() => vi.useRealTimers());

describe('Codex account data projection', () => {
  it('retains numeric usage only, without email, credentials, or arbitrary labels', () => {
    const result = normalizeUsage(account, { rateLimits: { primary: window, limitName: 'secret', credits: { token: 'secret' } } });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/secret|email|example\.test|accessToken|credits/);
  });
  it('supports multi-bucket results and nullable reset/window fields', () => {
    const result = normalizeUsage(account, { rateLimitsByLimitId: {
      codex: { primary: { usedPercent: 0 } }, codex_other: { secondary: { usedPercent: 100 } },
    } });
    expect(result.ok && result.usage.buckets).toEqual([
      { id: 'codex', primary: { usedPercent: 0, windowDurationMins: null, resetsAt: null }, secondary: null },
      { id: 'codex_other', primary: null, secondary: { usedPercent: 100, windowDurationMins: null, resetsAt: null } },
    ]);
  });
  it('does not invent quotas when logged out, using API keys, or receiving no windows', () => {
    expect(normalizeUsage({ account: null }, {})).toEqual({ ok: false, code: 'NOT_AUTHENTICATED' });
    expect(normalizeUsage({ account: { type: 'apiKey' } }, {})).toEqual({ ok: false, code: 'UNSUPPORTED' });
    expect(normalizeUsage(account, { rateLimits: { primary: null } })).toEqual({ ok: false, code: 'UNAVAILABLE' });
    expect(normalizeUsage(account, { rateLimits: { primary: { ...window, usedPercent: -1 } } })).toEqual({ ok: false, code: 'INVALID_RESPONSE' });
  });
  it('formats remaining quota, real window durations, timestamp, and stale labels', () => {
    const text = formatUsage({ agentId: 'rdp-01', usage: sample(), cached: true, error: 'OFFLINE' });
    expect(text).toContain('5 jam: tersisa 92%');
    expect(text).toContain('mingguan: tersisa 58%');
    expect(text).toContain('DATA TERAKHIR');
    expect(text).toContain('Asia/Makassar');
    expect(text).toContain('Limit akun ChatGPT');
    expect(formatUsage({ agentId: 'rdp-01', cached: false, error: 'NOT_AUTHENTICATED' })).toContain('belum login');
  });
});

describe('usage requests, caching and failure handling', () => {
  function fixture(capabilities = ['system.status', 'codex.usage']) {
    const registry = new AgentRegistry();
    registry.observe('rdp-01', metrics);
    registry.setCapabilities('rdp-01', capabilities);
    const send = vi.fn((_id: string, _message: object) => true);
    const service = new UsageService(registry, send, 1_000, 30_000);
    const requestId = () => (send.mock.calls.at(-1)![1] as { payload: { requestId: string } }).payload.requestId;
    return { registry, send, service, requestId };
  }
  it('coalesces concurrent requests and serves a recent cache without new work', async () => {
    const { service, send, requestId } = fixture();
    const first = service.read('rdp-01');
    const second = service.read('rdp-01');
    expect(send).toHaveBeenCalledTimes(1);
    service.accept('rdp-01', requestId(), { ok: true, usage: sample() });
    expect((await first).cached).toBe(false);
    expect((await second).usage?.plan).toBe('plus');
    expect((await service.read('rdp-01')).cached).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    service.close();
  });
  it('ignores wrong identities and unknown request IDs', async () => {
    const { service, requestId } = fixture();
    const result = service.read('rdp-01');
    service.accept('rdp-02', requestId(), { ok: true, usage: sample() });
    service.accept('rdp-01', 'not-a-request', { ok: true, usage: sample() });
    service.disconnect('rdp-01');
    expect((await result).error).toBe('OFFLINE');
  });
  it('times out, clears its pending slot, and permits a new request', async () => {
    vi.useFakeTimers();
    const { service, send } = fixture();
    const first = service.read('rdp-01');
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await first).error).toBe('TIMEOUT');
    const next = service.read('rdp-01');
    expect(send).toHaveBeenCalledTimes(2);
    service.close();
    expect((await next).error).toBe('OFFLINE');
  });
  it('shows prior data as stale when the agent disconnects', async () => {
    const { service, registry, requestId, send } = fixture();
    const first = service.read('rdp-01');
    service.accept('rdp-01', requestId(), { ok: true, usage: sample() });
    await first;
    registry.disconnect('rdp-01');
    const offline = await service.read('rdp-01');
    expect(offline.error).toBe('OFFLINE');
    expect(offline.cached).toBe(true);
    expect(offline.usage?.plan).toBe('plus');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('rejects unsupported old agents and preserves capabilities across heartbeats', async () => {
    const { registry, service, send } = fixture(['system.status']);
    registry.observe('rdp-01', metrics);
    expect(registry.list()[0]?.capabilities).toEqual(['system.status']);
    expect((await service.read('rdp-01')).error).toBe('UNSUPPORTED');
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects stale or future provider timestamps', async () => {
    const { service, requestId } = fixture();
    const result = service.read('rdp-01');
    service.accept('rdp-01', requestId(), { ok: true, usage: { ...sample(), fetchedAt: new Date(Date.now() - 120_000).toISOString() } });
    expect((await result).error).toBe('INVALID_RESPONSE');
  });
  it('discards both cached and delayed usage when an account operation or generation changes', async () => {
    const { service, requestId, send } = fixture();
    const old = service.read('rdp-01'); const oldId = requestId();
    service.authGate('rdp-01', true, 'generation-old');
    expect((await old).error).toBe('UNAVAILABLE');
    expect((await service.read('rdp-01')).usage).toBeUndefined();
    service.authGate('rdp-01', false, 'generation-new');
    service.accept('rdp-01', oldId, { ok: true, usage: sample() });
    const fresh = service.read('rdp-01'); expect(send).toHaveBeenCalledTimes(2);
    service.accept('rdp-01', requestId(), { ok: true, usage: sample() }); await fresh;
    service.authGate('rdp-01', false, 'another-generation');
    const next = service.read('rdp-01'); expect(send).toHaveBeenCalledTimes(3);
    service.close(); expect((await next).usage).toBeUndefined();
  });
});
