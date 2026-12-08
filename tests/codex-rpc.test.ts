import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));
import { readCodexUsage } from '../apps/agent/src/codex-usage.js';

function fakeProcess() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(() => true) });
  const requests: Array<Record<string, unknown>> = [];
  child.stdin.on('data', chunk => requests.push(JSON.parse(chunk.toString())));
  spawnMock.mockReturnValue(child);
  const respond = (message: unknown) => child.stdout.write(JSON.stringify(message) + '\n');
  return { child, requests, respond };
}
beforeEach(() => spawnMock.mockReset());
afterEach(() => vi.useRealTimers());
describe('Codex stdio protocol without starting a real CLI', () => {
  it('only initializes and reads account/limits, then kills its owned process', async () => {
    const f = fakeProcess();
    const result = readCodexUsage({executable:process.execPath});
    expect(spawnMock.mock.calls[0]?.[1]).toEqual(['app-server', '--listen', 'stdio://']);
    expect(spawnMock.mock.calls[0]?.[2].shell).toBe(false);
    f.respond({ id: 0, result: { userAgent: 'test' } });
    f.respond({ id: 1, result: { account: { type: 'chatgpt', planType: 'plus', email: 'private@example.test' } } });
    f.respond({ id: 2, result: { rateLimits: { primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: null } } } });
    expect((await result).ok).toBe(true);
    expect(f.requests.map(value => value.method)).toEqual(['initialize', 'initialized', 'account/read', 'account/rateLimits/read']);
    expect(f.child.kill).toHaveBeenCalled();
  });
  it('does not initiate login if no account is authenticated', async () => {
    const f = fakeProcess();
    const result = readCodexUsage({executable:process.execPath});
    f.respond({ id: 0, result: {} });
    f.respond({ id: 1, result: { account: null } });
    expect(await result).toEqual({ ok: false, code: 'NOT_AUTHENTICATED' });
    expect(f.requests.map(value => value.method)).not.toContain('account/login/start');
  });
  it('handles unsupported methods without echoing raw provider errors', async () => {
    const f = fakeProcess();
    const result = readCodexUsage({executable:process.execPath});
    f.respond({ id: 0, error: { code: -32601, message: 'secret error payload' } });
    expect(await result).toEqual({ ok: false, code: 'UNSUPPORTED' });
  });
  it('bounds the wait and cleans up on timeout or disconnect', async () => {
    vi.useFakeTimers();
    let f = fakeProcess();
    let result = readCodexUsage({ executable:process.execPath,timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toEqual({ ok: false, code: 'TIMEOUT' });
    expect(f.child.kill).toHaveBeenCalled();
    f = fakeProcess();
    const abort = new AbortController();
    result = readCodexUsage({ executable:process.execPath,signal: abort.signal });
    abort.abort();
    expect(await result).toEqual({ ok: false, code: 'UNAVAILABLE' });
    expect(f.child.kill).toHaveBeenCalled();
  });
  it('rejects malformed output and unexpected server requests', async () => {
    let f = fakeProcess();
    let result = readCodexUsage({executable:process.execPath});
    f.child.stdout.write('not-json\n');
    expect(await result).toEqual({ ok: false, code: 'INVALID_RESPONSE' });
    f = fakeProcess();
    result = readCodexUsage({executable:process.execPath});
    f.respond({ method: 'account/chatgptAuthTokens/refresh', id: 99, params: {} });
    expect(await result).toEqual({ ok: false, code: 'UNSUPPORTED' });
    expect(f.requests).toHaveLength(1);
  });
  it('handles partial JSON lines and ignores informational notifications', async () => {
    const f = fakeProcess();
    const result = readCodexUsage({executable:process.execPath});
    f.child.stdout.write('{"id":0,');
    f.child.stdout.write('"result":{}}\n');
    f.respond({ method: 'account/rateLimits/updated', params: {} });
    f.respond({ id: 1, result: { account: null } });
    expect(await result).toEqual({ ok: false, code: 'NOT_AUTHENTICATED' });
  });
});
