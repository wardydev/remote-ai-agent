import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';

const temporaryDirectories: string[] = [];
afterEach(() => { for (const path of temporaryDirectories.splice(0)) rmSync(path, { recursive: true, force: true }); });

function fixture(credential: string) {
  const root = mkdtempSync(join(tmpdir(), 'remote-setup-test-'));
  temporaryDirectories.push(root);
  mkdirSync(join(root, 'scripts'));
  copyFileSync('scripts/setup-local.ts', join(root, 'scripts/setup-local.ts'));
  copyFileSync('.env.example', join(root, '.env.example'));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'credential.md'), credential);
  const run = () => spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/setup-local.ts', '--import-credentials'], { cwd: root, encoding: 'utf8' });
  return { root, run };
}

it('imports Markdown-escaped credentials without exposing them or copying the RDP login', () => {
  const token = '123456:dummy_bot_token';
  const { root, run } = fixture(`bot telegram: ${token.replaceAll('_', '\\_')}\ntelegram id: 123456\nAPI key DeepInfra: dummy-provider-key\nrdp: private-rdp-login`);
  const result = run();
  expect(result.status).toBe(0);
  const env = readFileSync(join(root, '.env'), 'utf8');
  expect(env).toContain(`TELEGRAM_BOT_TOKEN=${token}`);
  expect(env).toMatch(/^AGENT_TOKEN=[a-f0-9]{64}$/m);
  expect(env).toContain('TELEGRAM_ENABLED=false');
  expect(env).not.toContain('private-rdp-login');
  expect(result.stdout + result.stderr).not.toContain(token);
  expect(result.stdout + result.stderr).not.toContain('dummy-provider-key');
  if (process.platform !== 'win32') expect(statSync(join(root, '.env')).mode & 0o777).toBe(0o600);
  expect(run().status).toBe(1);
  expect(readFileSync(join(root, '.env'), 'utf8')).toBe(env);
});

it('does not write a partial configuration if a credential is malformed', () => {
  const { root, run } = fixture('bot telegram: malformed\ntelegram id: 123456\nAPI key DeepInfra: dummy-key');
  expect(run().status).toBe(1);
  expect(existsSync(join(root, '.env'))).toBe(false);
});
