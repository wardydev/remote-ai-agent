import {canonicalCodexExecutable} from './codex-executable.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { codexUsageSchema, type UsageError, type UsageResult } from '@remote/protocol';
import { z } from 'zod';

export class UsageReadError extends Error {
  constructor(public readonly code: UsageError) { super(code); }
}

// Only these numeric quota fields cross the Agent boundary; emails, auth tokens,
// raw provider messages, credits and arbitrary account metadata are discarded.
const providerWindow = z.object({
  usedPercent: z.number().finite().min(0).max(100),
  windowDurationMins: z.number().int().positive().max(5_256_000).nullish(),
  resetsAt: z.number().int().nonnegative().max(253_402_300_799).nullish(),
});
const providerBucket = z.object({
  limitId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).nullish(),
  primary: providerWindow.nullish(), secondary: providerWindow.nullish(),
});
const providerLimits = z.object({
  rateLimits: providerBucket.nullish(),
  rateLimitsByLimitId: z.record(providerBucket).nullish(),
});
const accountResponse = z.object({
  account: z.object({ type: z.string(), planType: z.string().nullish() }).nullable(),
});

export function normalizeUsage(accountInput: unknown, limitsInput: unknown, now = new Date()): UsageResult {
  const account = accountResponse.safeParse(accountInput);
  if (!account.success) return { ok: false, code: 'INVALID_RESPONSE' };
  if (!account.data.account) return { ok: false, code: 'NOT_AUTHENTICATED' };
  if (account.data.account.type !== 'chatgpt') return { ok: false, code: 'UNSUPPORTED' };
  const limits = providerLimits.safeParse(limitsInput);
  if (!limits.success) return { ok: false, code: 'INVALID_RESPONSE' };
  const data = limits.data;
  const entries = Object.entries(data.rateLimitsByLimitId ?? {});
  if (!entries.length && data.rateLimits) entries.push([data.rateLimits.limitId ?? 'codex', data.rateLimits]);
  if (!entries.length) return { ok: false, code: 'UNAVAILABLE' };
  const safePlan = codexUsageSchema.shape.plan.safeParse(account.data.account.planType);
  const window = (value: z.infer<typeof providerWindow> | null | undefined) => value
    ? { usedPercent: value.usedPercent, windowDurationMins: value.windowDurationMins ?? null, resetsAt: value.resetsAt ?? null } : null;
  const usage = codexUsageSchema.safeParse({
    fetchedAt: now.toISOString(), plan: safePlan.success ? safePlan.data : 'unknown',
    buckets: entries.map(([id, bucket]) => ({ id, primary: window(bucket.primary), secondary: window(bucket.secondary) })),
  });
  if (!usage.success) return { ok: false, code: 'INVALID_RESPONSE' };
  if (!usage.data.buckets.some(bucket => bucket.primary || bucket.secondary)) return { ok: false, code: 'UNAVAILABLE' };
  return { ok: true, usage: usage.data };
}

export function resolveCodexExecutable(override?: string): string {
  if (override) {
    if (!path.isAbsolute(override) || !existsSync(override)
      || (process.platform === 'win32' && path.extname(override).toLowerCase() !== '.exe')) {
      throw new UsageReadError('CODEX_NOT_FOUND');
    }
    if(process.platform==='win32')return override;
    try{return canonicalCodexExecutable(override);}catch{throw new UsageReadError('CODEX_NOT_FOUND');}
  }
  if (process.platform !== 'win32') {
    for(const directory of (process.env.PATH??'').split(path.delimiter).filter(Boolean)){
      const candidate=path.join(directory,'codex');if(!path.isAbsolute(candidate)||!existsSync(candidate))continue;
      try{return canonicalCodexExecutable(candidate);}catch{throw new UsageReadError('CODEX_NOT_FOUND');}
    }
    return 'codex'; // Let spawn report ENOENT when no PATH entry exists.
  }
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const npmRoots = [
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules') : '',
    path.join(path.dirname(process.execPath), 'node_modules'),
  ].filter(Boolean);
  for (const root of npmRoots) {
    for (const vendor of [
      path.join(root, '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${arch}`, 'vendor'),
      path.join(root, '@openai', 'codex', 'vendor'),
    ]) {
      const candidate = path.join(vendor, triple, 'bin', 'codex.exe');
      if (existsSync(candidate)) return candidate;
    }
  }
  // Windows .cmd shims require a shell. Resolve the native .exe instead.
  throw new UsageReadError('CODEX_NOT_FOUND');
}

export interface UsageProcessOptions {
  executable?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  credentialStore?:'file'|'auto'|'keyring';
  onProcess?:(child:ChildProcessWithoutNullStreams)=>void;
}

// A short-lived stdio RPC client. It has no thread/start, turn/start, login,
// shell, or model-execution method and never exposes an app-server listener.
export async function readCodexUsage(options: UsageProcessOptions = {}): Promise<UsageResult> {
  if (options.signal?.aborted) return { ok: false, code: 'UNAVAILABLE' };
  let executable: string;
  try { executable = resolveCodexExecutable(options.executable); }
  catch { return { ok: false, code: 'CODEX_NOT_FOUND' }; }
  return new Promise(resolve => {
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(executable, ['app-server', '--listen', 'stdio://',...(options.credentialStore?['-c',`cli_auth_credentials_store="${options.credentialStore}"`]:[])], {
        shell: false, windowsHide: true, cwd: os.homedir(), stdio: ['pipe', 'pipe', 'pipe'],
      });
      options.onProcess?.(proc);
    } catch { resolve({ ok: false, code: 'CODEX_NOT_FOUND' }); return; }
    let done = false;
    let buffer = '';
    let bytes = 0;
    let stderrBytes = 0;
    let account: unknown;
    let expectedId = 0;
    const decoder = new StringDecoder('utf8');
    const timeout = setTimeout(() => finish({ ok: false, code: 'TIMEOUT' }), options.timeoutMs ?? 12_000);
    const abort = () => finish({ ok: false, code: 'UNAVAILABLE' });
    function finish(result: UsageResult) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', abort);
      proc.stdin.end();
      // Kill the owned app-server process. No threads or child commands are started.
      proc.kill();
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
        const force = setTimeout(() => {
          if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
        }, 500);
        force.unref();
        proc.once('close', () => clearTimeout(force));
      }
      resolve(result);
    }
    function send(message: unknown) {
      if (!done && !proc.stdin.destroyed) proc.stdin.write(JSON.stringify(message) + '\n');
    }
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) { abort(); return; }
    proc.on('error', error => finish({ ok: false, code: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'CODEX_NOT_FOUND' : 'UNAVAILABLE' }));
    proc.on('close', () => finish({ ok: false, code: 'UNAVAILABLE' }));
    proc.stdin.on('error', () => finish({ ok: false, code: 'UNAVAILABLE' }));
    proc.stderr.on('data', (chunk: Buffer) => {
      // Drain without storing or logging token-bearing diagnostics.
      stderrBytes += chunk.length;
      if (stderrBytes > 1_048_576) finish({ ok: false, code: 'INVALID_RESPONSE' });
    });
    proc.stdout.on('data', (chunk: Buffer) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > 1_048_576) { finish({ ok: false, code: 'INVALID_RESPONSE' }); return; }
      buffer += decoder.write(chunk);
      let newline: number;
      while (!done && (newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let msg: Record<string, unknown>;
        try {
          const value: unknown = JSON.parse(line);
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
          msg = value as Record<string, unknown>;
        } catch { finish({ ok: false, code: 'INVALID_RESPONSE' }); return; }
        // Notifications are informational. Any server-initiated request is denied.
        if ('method' in msg) {
          if ('id' in msg) finish({ ok: false, code: 'UNSUPPORTED' });
          continue;
        }
        if (msg.id !== expectedId) { finish({ ok: false, code: 'INVALID_RESPONSE' }); return; }
        if (msg.error) {
          const error = msg.error as { code?: unknown };
          finish({ ok: false, code: error.code === -32601 ? 'UNSUPPORTED' : 'UNAVAILABLE' }); return;
        }
        if (!('result' in msg)) { finish({ ok: false, code: 'INVALID_RESPONSE' }); return; }
        if (expectedId === 0) {
          send({ method: 'initialized', params: {} });
          expectedId = 1;
          send({ method: 'account/read', id: 1, params: { refreshToken: false } });
        } else if (expectedId === 1) {
          const parsed = accountResponse.safeParse(msg.result);
          if (!parsed.success) { finish({ ok: false, code: 'INVALID_RESPONSE' }); return; }
          if (!parsed.data.account) { finish({ ok: false, code: 'NOT_AUTHENTICATED' }); return; }
          if (parsed.data.account.type !== 'chatgpt') { finish({ ok: false, code: 'UNSUPPORTED' }); return; }
          account = msg.result;
          expectedId = 2;
          send({ method: 'account/rateLimits/read', id: 2 });
        } else {
          finish(normalizeUsage(account, msg.result));
        }
      }
    });
    send({ method: 'initialize', id: 0, params: { clientInfo: { name: 'remote_ai_agent', title: 'Remote AI Agent usage reader', version: '0.1.0' } } });
  });
}
