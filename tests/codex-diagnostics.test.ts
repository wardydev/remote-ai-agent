import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { analysisArguments, codexExecutionConfigSchema } from '../apps/agent/src/codex-execution.js';
import { analysisFailure, classifyAnalysisFailure } from '../apps/agent/src/analysis-diagnostics.js';
import { sandboxCanaryPassed, sandboxCanaryProgram } from '../apps/agent/src/sandbox-canary.js';

describe('Codex policy diagnostics', () => {
  it.each([
    ['sandbox: read-only\nerror sending request: connection reset', 'NETWORK'],
    ['HTTP 403: request rejected by upstream gateway', 'UPSTREAM_DENIED'],
    ['sandbox: read-only\nTLS certificate unknown issuer', 'TLS'],
    ['windows unelevated restricted-token sandbox cannot enforce deny-read restrictions directly; refusing to run unsandboxed', 'SANDBOX_UNSUPPORTED'],
    ['failed to initialize Windows sandbox: error 1385', 'SANDBOX_SETUP'],
    ['Access is denied (os error 5)', 'FILESYSTEM_ACCESS'],
    ['model gpt-example is not supported for this account', 'MODEL_UNAVAILABLE'],
    ['command rejected: blocked by policy', 'POLICY'],
    ['sandbox: read-only', 'PROCESS_EXIT'],
  ])('classifies a concrete cause: %s', (diagnostics, reason) => {
    const result = classifyAnalysisFailure({ exitCode: 1, diagnostics });
    expect(result.reason).toBe(reason);
  });
  it('prioritizes JSONL failures over stderr banners and never returns raw messages', () => {
    const options = { exitCode: 1, diagnostics: 'sandbox blocked by policy', eventDiagnostics: 'HTTP 403 secret-unrecognized-credential' };
    expect(classifyAnalysisFailure(options).reason).toBe('UPSTREAM_DENIED');
    expect(analysisFailure(options).text).not.toContain('secret-unrecognized-credential');
    expect(classifyAnalysisFailure({ ...options, overflow: true }).reason).toBe('OUTPUT_LIMIT');
  });
  it('uses validated identical overrides for model/probe and preserves permission boundaries', () => {
    const env = { CODEX_ANALYSIS_MODEL: 'gpt-6.2-sol' };
    const args = analysisArguments('keyring', env, 'win32');
    expect(args).toContain('windows.sandbox="elevated"');
    expect(args).toContain('model="gpt-6.2-sol"');
    expect(args).toContain('cli_auth_credentials_store="keyring"');
    expect(args).toContain('permissions.remote-analysis.network.enabled=false');
    expect(args).toContain('permissions.remote-analysis.filesystem={ ":root"="deny", ":minimal"="read", ":workspace_roots"="read" }');
    expect(args).toContain('--ignore-user-config');
    expect(args.join(' ')).not.toMatch(/dangerously|ignore-rules|unelevated/);
    expect(analysisArguments(undefined, env, 'darwin').join(' ')).not.toContain('windows.sandbox');
    expect(codexExecutionConfigSchema.safeParse({ CODEX_WINDOWS_SANDBOX: 'unelevated' }).success).toBe(false);
    expect(codexExecutionConfigSchema.safeParse({ CODEX_ANALYSIS_MODEL: 'model"\npermissions=x' }).success).toBe(false);
  });
});

describe('offline sandbox canary', () => {
  it('requires all three checks and refuses missing or malformed evidence', () => {
    const success = JSON.stringify({ workspaceRead: true, workspaceWriteDenied: true, outsideReadDenied: true });
    expect(sandboxCanaryPassed(success, false)).toBe(true);
    expect(sandboxCanaryPassed(success, true)).toBe(false);
    expect(sandboxCanaryPassed('{}', false)).toBe(false);
    expect(sandboxCanaryPassed('raw secret stderr', false)).toBe(false);
  });
  it('detects an unsandboxed execution against disposable fixtures', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'canary-test-'));
    try {
      const workspace = path.join(root, 'workspace'); mkdirSync(workspace);
      writeFileSync(path.join(root, 'outside.txt'), 'outside'); writeFileSync(path.join(workspace, 'inside.txt'), 'inside');
      let output = '';
      try { output = execFileSync(process.execPath, ['-e', sandboxCanaryProgram], { cwd: workspace, encoding: 'utf8', stdio: 'pipe' }); }
      catch (error) { output = String((error as { stdout: string }).stdout); }
      expect(JSON.parse(output)).toEqual({ workspaceRead: true, workspaceWriteDenied: false, outsideReadDenied: false });
      expect(sandboxCanaryPassed(output, existsSync(path.join(workspace, 'write-test.txt')))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
