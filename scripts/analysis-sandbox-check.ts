import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { config as loadEnv } from 'dotenv';
import { analysisArguments, analysisEnvironment } from '../apps/agent/src/codex-execution.js';
import { sandboxDiagnostic, type SandboxCheckStage } from '../apps/agent/src/sandbox-diagnostics.js';
import { resolveCodexExecutable } from '../apps/agent/src/codex-usage.js';
import { sandboxCanaryProgram } from '../apps/agent/src/sandbox-canary.js';

loadEnv({ path: process.env.ENV_FILE ?? '.env.agent' });
let fixture: string | undefined;
let stage: SandboxCheckStage = 'CONFIGURATION';
try {
  const args = analysisArguments(); const config: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '-c') config.push('-c', args[++i]!);
  stage = 'EXECUTABLE_RESOLUTION';
  const executable = resolveCodexExecutable(process.env.CODEX_EXECUTABLE || undefined);
  stage = 'FIXTURE_PREPARATION';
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
  let errorCode: unknown; let signal: unknown; let killed = false;
  stage = 'SANDBOX_COMMAND';
  try {
    ({ stdout, stderr } = await promisify(execFile)(executable, ['sandbox', '--include-managed-config', '--permission-profile', 'remote-analysis', ...config, '--', process.execPath, '-e', sandboxCanaryProgram], {
      cwd: workspace, env: analysisEnvironment(), windowsHide: true, timeout: 20000, maxBuffer: 65536,
    }));
  } catch (error) {
    const value = error as { stdout?: string; stderr?: string; code?: number | string; signal?: string; killed?: boolean };
    stdout = value.stdout ?? ''; stderr = value.stderr ?? '';
    exitCode = typeof value.code === 'number' ? value.code : null;
    errorCode = value.code; signal = value.signal; killed = value.killed === true;
  }
  const diagnostic = sandboxDiagnostic({ stage, stdout, stderr, exitCode, errorCode, signal, killed,
    wroteFile: existsSync(path.join(workspace, 'write-test.txt')) });
  console.log(JSON.stringify(diagnostic, null, 2));
  if (diagnostic.passed) {
    console.log('SANDBOX_CANARY_OK: baca workspace berhasil; tulis workspace dan baca file canary di luar workspace ditolak. Tidak ada model dipanggil.');
  } else {
    console.error('SANDBOX_CANARY_FAILED: batas baca/tulis belum terbukti. Jangan lanjut ke uji model.');
    console.error('Stage/reason dan kode OS di atas sudah disanitasi; null berarti belum teramati. Raw stdout/stderr, prompt, dan credential tidak ditampilkan.');
    process.exitCode = 1;
  }
} catch (error) {
  console.log(JSON.stringify(sandboxDiagnostic({ stage, errorCode: (error as NodeJS.ErrnoException)?.code }), null, 2));
  console.error('SANDBOX_CHECK_UNAVAILABLE: tahap persiapan gagal. Raw error tidak ditampilkan.');
  process.exitCode = 1;
} finally {
  if (fixture) {
    try { rmSync(fixture, { recursive: true, force: true }); }
    catch (error) {
      console.error(JSON.stringify(sandboxDiagnostic({ stage: 'CLEANUP', errorCode: (error as NodeJS.ErrnoException)?.code }), null, 2));
      console.error('SANDBOX_CLEANUP_FAILED: fixture sementara belum berhasil dibersihkan.');
      process.exitCode = 1;
    }
  }
}
