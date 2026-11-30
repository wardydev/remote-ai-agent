import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { resolveCodexExecutable } from '../apps/agent/src/codex-usage.js';
import { analysisEnvironment } from '../apps/agent/src/analysis.js';

loadEnv({ path: process.env.ENV_FILE ?? '.env.agent' });
const directory = mkdtempSync(path.join(os.tmpdir(), 'remote-codex-auth-check-'));
try {
  const executable = resolveCodexExecutable(process.env.CODEX_EXECUTABLE || undefined);
  await promisify(execFile)(executable, ['app-server', 'generate-json-schema', '--experimental', '--out', directory], {
    env: { ...analysisEnvironment(), CODEX_HOME: directory }, timeout: 20000,
    maxBuffer: 1_048_576, windowsHide: true,
  });
  const read = (name: string) => JSON.parse(readFileSync(path.join(directory, 'v2', name + '.json'), 'utf8'));
  const response = read('LoginAccountResponse');
  const device = response.oneOf?.find((variant: any) => variant.properties?.type?.enum?.includes('chatgptDeviceCode'));
  const params = JSON.stringify(read('LoginAccountParams'));
  const complete = read('AccountLoginCompletedNotification');
  if (!params.includes('chatgptDeviceCode') || !['loginId', 'userCode', 'verificationUrl'].every(key => device?.required?.includes(key))
    || !complete.properties?.success || !read('GetAccountResponse').properties?.account) throw new Error('Unsupported schema');
  console.log('Codex device-code RPC schema compatible. No account, credentials or model was accessed. Device authorization availability must still be verified in the dashboard.');
} catch {
  console.error('Codex auth compatibility check failed. Check the native Codex executable/version; raw CLI output omitted.');
  process.exitCode = 1;
} finally { rmSync(directory, { recursive: true, force: true }); }
