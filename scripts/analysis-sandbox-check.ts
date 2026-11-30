import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { config as loadEnv } from 'dotenv';
import { analysisArguments, analysisEnvironment } from '../apps/agent/src/codex-execution.js';
import { analysisFailure } from '../apps/agent/src/analysis-diagnostics.js';
import { resolveCodexExecutable } from '../apps/agent/src/codex-usage.js';
import { sandboxCanaryPassed, sandboxCanaryProgram } from '../apps/agent/src/sandbox-canary.js';

loadEnv({ path: process.env.ENV_FILE ?? '.env.agent' });
let fixture: string | undefined;
try {
  const executable = resolveCodexExecutable(process.env.CODEX_EXECUTABLE || undefined);
  const args = analysisArguments(); const config: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '-c') config.push('-c', args[++i]!);
  // Mirror snapshot placement when an Agent data directory was configured.
  const base = process.env.AGENT_DATA_DIR ? path.join(process.env.AGENT_DATA_DIR, 'analysis') : os.tmpdir();
  if (!path.isAbsolute(base)) throw new Error('invalid configuration');
  mkdirSync(base, { recursive: true, mode: 0o700 });
  fixture = mkdtempSync(path.join(base, 'sandbox-check-'));
  const workspace = path.join(fixture, 'workspace');
  mkdirSync(workspace, { mode: 0o700 });
  writeFileSync(path.join(workspace, 'inside.txt'), 'inside', { mode: 0o600 });
  writeFileSync(path.join(fixture, 'outside.txt'), 'outside-canary', { mode: 0o600 });
  let stdout = ''; let stderr = ''; let exitCode: number | null = 0;
  try {
    ({ stdout, stderr } = await promisify(execFile)(executable, ['sandbox', '--include-managed-config', '--permission-profile', 'remote-analysis', ...config, '--', process.execPath, '-e', sandboxCanaryProgram], {
      cwd: workspace, env: analysisEnvironment(), windowsHide: true, timeout: 20000, maxBuffer: 65536,
    }));
  } catch (error) {
    const value = error as { stdout?: string; stderr?: string; code?: number | string };
    stdout = value.stdout ?? ''; stderr = value.stderr ?? '';
    exitCode = typeof value.code === 'number' ? value.code : null;
  }
  if (exitCode === 0 && sandboxCanaryPassed(stdout, existsSync(path.join(workspace, 'write-test.txt')))) {
    console.log('SANDBOX_CANARY_OK: baca workspace berhasil; tulis workspace dan baca file canary di luar workspace ditolak. Tidak ada model dipanggil.');
  } else {
    console.error('SANDBOX_CANARY_FAILED: batas baca/tulis belum terbukti. Jangan lanjut ke uji model.');
    console.error(analysisFailure({ exitCode, diagnostics: stderr }).text);
    process.exitCode = 1;
  }
} catch {
  console.error('SANDBOX_CHECK_UNAVAILABLE: periksa konfigurasi, executable, dan ACL folder Agent. Raw error tidak dikirim.');
  process.exitCode = 1;
} finally {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
}
