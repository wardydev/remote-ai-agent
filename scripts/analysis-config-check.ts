import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { config as loadEnv } from 'dotenv';
import { analysisArguments, analysisEnvironment, codexExecutionConfigSchema } from '../apps/agent/src/codex-execution.js';
import { analysisFailure } from '../apps/agent/src/analysis-diagnostics.js';
import { resolveCodexExecutable } from '../apps/agent/src/codex-usage.js';

loadEnv({ path: process.env.ENV_FILE ?? '.env.agent' });
const temporary = mkdtempSync(path.join(os.tmpdir(),'remote-codex-config-'));
try {
  const executable = resolveCodexExecutable(process.env.CODEX_EXECUTABLE || undefined);
  const settings = codexExecutionConfigSchema.parse(process.env);
  const version = await promisify(execFile)(executable, ['--version'], { env: analysisEnvironment(), timeout: 10000, maxBuffer: 65536, windowsHide: true });
  console.log(JSON.stringify({ executable, version: /^codex-cli [0-9.]+$/.test(version.stdout.trim()) ? version.stdout.trim() : 'UNKNOWN',
    platform: process.platform, release: os.release(), windowsUser: os.userInfo().username,
    codexHome: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    model: settings.CODEX_ANALYSIS_MODEL ?? 'packaged default (user config ignored)',
    windowsSandbox: process.platform === 'win32' ? settings.CODEX_WINDOWS_SANDBOX : 'not applicable',
    check: 'parser-only, isolated CODEX_HOME; credential store and runtime access not tested' }, null, 2));
  const args = analysisArguments(undefined, process.env, process.platform, { workspace: temporary }); const config: string[] = [];
  for (let i=0;i<args.length;i++) if (args[i] === '-c') config.push('-c',args[++i]!);
  // This command validates configuration only: no model turn, no paid request,
  // no auth refresh, and no modifications to the operator's Codex home/config.
  await promisify(execFile)(executable,['app-server','--strict-config','--print-startup-config','-c','approval_policy="never"',...config],{
    cwd: temporary,env: { ...analysisEnvironment(),CODEX_HOME: temporary },timeout: 15000,maxBuffer: 1_048_576,windowsHide: true,
  });
  console.log('Konfigurasi investigasi diterima oleh Codex lokal. Tidak ada model yang dipanggil. Login, kuota, dan eksekusi investigasi belum diuji.');
} catch (error) {
  const value = error as { code?: unknown; stderr?: unknown; signal?: string };
  console.error(analysisFailure({ exitCode: typeof value.code === 'number' ? value.code : null,diagnostics: typeof value.stderr === 'string' ? value.stderr : '',
    signal: value.signal,spawnError: typeof value.code === 'string' ? value.code : undefined }).text);
  process.exitCode = 1;
} finally { rmSync(temporary,{ recursive: true,force: true }); }
