import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { CodexAuthRpc } from '../apps/agent/src/codex-auth-rpc.js';
import { probeCodexModel } from '../apps/agent/src/codex-auth-probe.js';

function fixture(store = 'file', diagnostic = false) {
 const identity = { pid: 7123, parentPid: 1, createdAt: 'test-created', executable: process.execPath };
 const child = Object.assign(new EventEmitter(), { pid: identity.pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
 const requests: any[] = []; let journaled = false;
 const respond = (message: unknown) => child.stdout.write(JSON.stringify(message) + '\n');
 child.stdin.on('data', chunk => {
  expect(journaled).toBe(true);
  const value = JSON.parse(chunk.toString()); requests.push(value);
  if (value.method === 'initialize') respond({ id: value.id, result: {} });
  if (value.method === 'config/read') respond({ id: value.id, result: { config: { cli_auth_credentials_store: store } } });
  if (value.method === 'account/read') respond({ id: value.id, result: { account: null } });
 });
 child.stdin.on('finish', () => child.emit('close', 0));
 const launch = vi.fn(() => child) as unknown as typeof spawn;
 const inspector = { list: vi.fn(async () => [identity]), stopTree: vi.fn(async () => {}) };
 const errors: string[] = [];
 const rpc = new CodexAuthRpc(process.execPath, inspector, launch, diagnostic ? { cwd: process.cwd(), onError: text => errors.push(text) } : undefined);
 return { rpc, child, respond, requests, inspector, launch, errors, journal: () => { journaled = true; } };
}
describe('authentication RPC transport without touching credentials', () => {
 it('journals native identity before RPC, preserves credential storage mode, and allows only account calls', async () => {
  const f = fixture('keyring'); await f.rpc.start(f.journal);
  expect(f.rpc.credentialStore).toBe('keyring');
  expect(await f.rpc.request('account/read', { refreshToken: false })).toEqual({ account: null });
  await expect(f.rpc.request('thread/start' as any)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(f.requests.map(value => value.method)).toEqual(['initialize', 'initialized', 'config/read', 'account/read']);
  await f.rpc.close();
 });
 it('allows only read-only diagnostic RPCs and matches the analysis overrides', async () => {
  const f = fixture('file', true); await f.rpc.start(f.journal);
  await expect(f.rpc.request('account/logout')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  await expect(f.rpc.inspect('thread/start' as any)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  const pending = f.rpc.inspect('windowsSandbox/readiness');
  const request = f.requests.at(-1); f.respond({ id: request.id, result: { status: 'ready' } });
  expect(await pending).toEqual({ status: 'ready' });
  f.child.stderr.write('local-secret'); expect(f.errors).toEqual(['local-secret']);
  const args = (f.launch as any).mock.calls[0][1];
  expect(args).toContain('approval_policy="never"'); expect(args).toContain('permissions.remote-analysis.network.enabled=false');
  expect(f.requests.some(value => /^(account|thread|turn)\//.test(value.method))).toBe(false);
  await f.rpc.close();
 });
 it('rejects unsupported ephemeral credentials before any account mutation', async () => {
  const f = fixture('ephemeral'); await expect(f.rpc.start(f.journal)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  expect(f.requests.some(value => value.method === 'account/logout')).toBe(false); await f.rpc.close();
 });
 it('accepts split login notifications and binds completion to the matching login ID', async () => {
  const f = fixture(); await f.rpc.start(f.journal);
  f.child.stdout.write('{"method":"account/login/completed","params":');
  f.child.stdout.write('{"loginId":"other","success":true}}\n');
  const abort = new AbortController(); abort.abort();
  await expect(f.rpc.waitLogin('actual', abort.signal, Date.now() + 1000)).rejects.toMatchObject({ code: 'CANCELLED' });
  f.respond({ method: 'account/login/completed', params: { loginId: 'actual', success: true } });
  await f.rpc.waitLogin('actual', new AbortController().signal, Date.now() + 1000); await f.rpc.close();
 });
 it('does not forward raw provider diagnostics and refuses server-initiated credential requests', async () => {
  const f = fixture(); await f.rpc.start(f.journal);
  f.respond({ method: 'account/login/completed', params: { loginId: 'actual', success: false, error: 'device login not enabled secret-test' } });
  await expect(f.rpc.waitLogin('actual', new AbortController().signal, Date.now() + 1000)).rejects.toMatchObject({ code: 'DEVICE_LOGIN_UNAVAILABLE', message: 'DEVICE_LOGIN_UNAVAILABLE' });
  f.respond({ id: 77, method: 'account/chatgptAuthTokens/refresh', params: {} });
  await expect(f.rpc.request('account/read')).rejects.toMatchObject({ code: 'UNSUPPORTED' }); await f.rpc.close();
 });
 it('bounds accumulated output', async () => {
  const f = fixture(); await f.rpc.start(f.journal); f.child.stderr.write(Buffer.alloc(1_048_577));
  await expect(f.rpc.request('account/read')).rejects.toMatchObject({ code: 'RPC_FAILED' }); await f.rpc.close();
 });
 it.each(['OK','UPSTREAM_DENIED','SANDBOX_UNSUPPORTED'])('uses a fixed probe and consumes JSONL error events: %s', async (expected) => {
  const identity = { pid: 7124, parentPid: 1, createdAt: 'test-probe', executable: process.execPath };
  const child = Object.assign(new EventEmitter(), { pid: identity.pid, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  let prompt = ''; let journaled = false;
  child.stdin.on('data', chunk => { expect(journaled).toBe(true); prompt += chunk.toString(); });
  child.stdin.on('finish', () => {
   child.stderr.write('sandbox: read-only\n');
   const event = expected === 'OK' ? { type: 'item.completed', item: { type: 'agent_message', text: 'OK' } }
    : { type: 'error', message: expected === 'UPSTREAM_DENIED' ? 'HTTP 403 private-secret' : 'restricted-token sandbox cannot enforce deny-read restrictions' };
   // Final event without a newline must also be consumed.
   child.stdout.write(JSON.stringify(event)); child.emit('close', expected === 'OK' ? 0 : 1);
  });
  const launch = vi.fn(() => child);
  const result = await probeCodexModel({ executable: process.execPath, credentialStore: 'keyring', signal: new AbortController().signal, deadline: Date.now() + 2000,
   onIdentity: () => { journaled = true; }, inspector: { list: async () => [identity], stopTree: async () => {} }, launch: launch as unknown as typeof spawn });
  expect(result).toBe(expected); expect(prompt).toContain('Balas tepat OK');
  const args = (launch.mock.calls as unknown as any[][])[0]![1] as string[];
  expect(args).toContain('cli_auth_credentials_store="keyring"'); expect(args).toContain('--ephemeral'); expect(args).toContain('--ignore-user-config');
 });
});
