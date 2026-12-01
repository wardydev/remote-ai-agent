import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { analysisArguments, codexExecutionConfigSchema } from '../apps/agent/src/codex-execution.js';
import { analysisFailure, classifyAnalysisFailure } from '../apps/agent/src/analysis-diagnostics.js';
import { sandboxDiagnostic } from '../apps/agent/src/sandbox-diagnostics.js';
import { sandboxCanaryPassed, sandboxCanaryProgram, readSandboxCanary, canaryStartMarker, canaryResultMarker } from '../apps/agent/src/sandbox-canary.js';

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
    expect(args.find(arg => arg.startsWith('permissions.remote-analysis.filesystem='))).toContain('":root"="read"');
    expect(args).toContain('--ignore-user-config');
    expect(args.join(' ')).not.toMatch(/dangerously|ignore-rules|unelevated/);
    expect(analysisArguments(undefined, env, 'darwin').join(' ')).not.toContain('windows.sandbox');
    expect(codexExecutionConfigSchema.safeParse({ CODEX_WINDOWS_SANDBOX: 'unelevated' }).success).toBe(false);
    expect(codexExecutionConfigSchema.safeParse({ CODEX_ANALYSIS_MODEL: 'model"\npermissions=x' }).success).toBe(false);
  });
});

describe('offline sandbox canary', () => {
  it('requires all three checks and refuses missing or malformed evidence', () => {
    const success = canaryStartMarker+'\n'+canaryResultMarker+JSON.stringify({ workspaceRead: true, workspaceWriteDenied: true, outsideReadDenied: true });
    expect(sandboxCanaryPassed(success, false)).toBe(true);
    expect(sandboxCanaryPassed(success, true)).toBe(false);
    expect(sandboxCanaryPassed('{}', false)).toBe(false);
    expect(sandboxCanaryPassed('raw secret stderr', false)).toBe(false);
  });
  it('detects an unsandboxed execution against disposable fixtures', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'canary-test-'));
    try {
      const workspace = path.join(root, 'workspace'); mkdirSync(workspace);
      mkdirSync(path.join(root, 'private')); writeFileSync(path.join(root, 'private', 'outside.txt'), 'outside'); writeFileSync(path.join(workspace, 'inside.txt'), 'inside');
      let output = '';
      writeFileSync(path.join(workspace, 'canary.cjs'), sandboxCanaryProgram);
      try { output = execFileSync(process.execPath, ['canary.cjs'], { cwd: workspace, encoding: 'utf8', stdio: 'pipe' }); }
      catch (error) { output = String((error as { stdout: string }).stdout); }
      expect(readSandboxCanary(output)).toMatchObject({ started: true, completed: true, workspaceRead: true, workspaceWriteDenied: false, outsideReadDenied: false, operations: { workspaceRead: 'OK', workspaceWrite: 'OK', outsideRead: 'OK' } });
      expect(sandboxCanaryPassed(output, existsSync(path.join(workspace, 'write-test.txt')))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});


describe('sanitized sandbox failure stages', () => {
  const report = (checks: Record<string, unknown>) => `${canaryStartMarker}\r\n${canaryResultMarker}${JSON.stringify(checks)}\r\n`;
  it('distinguishes an unobserved canary start from completed but failed boundaries', () => {
    const beforeStart = sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 1, stderr: 'opaque private failure' });
    expect(beforeStart).toMatchObject({ stage: 'CANARY_START_NOT_OBSERVED', canaryStarted: false, canaryCompleted: false,
      checks: { workspaceRead: null, workspaceWriteDenied: null, outsideReadDenied: null }, stderrPresent: true });
    const during = sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 1, stdout: canaryStartMarker+'\n' });
    expect(during).toMatchObject({ stage: 'CANARY_EXECUTION', reason: 'CANARY_RESULT_MISSING' });
    const boundary = sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 2, stdout: report({ workspaceRead: true, workspaceWriteDenied: true, outsideReadDenied: false,
      operations: { workspaceRead: 'OK', workspaceWrite: 'EPERM', outsideRead: 'ENOENT' } }) });
    expect(boundary).toMatchObject({ stage: 'BOUNDARY_CHECKS', reason: 'BOUNDARY_CHECK_FAILED', passed: false, operations: { outsideRead: 'ENOENT' } });
  });
  it('classifies known errors on stdout too, without disclosing arbitrary fields', () => {
    const result = sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 1, stdout: 'failed to initialize sandbox: os error 1385 secret-a', stderr: 'secret-b' });
    expect(result).toMatchObject({ reason: 'SANDBOX_SETUP', win32Code: 1385, stdoutPresent: true, stderrPresent: true });
    expect(JSON.stringify(result)).not.toMatch(/secret-a|secret-b/);
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 1, stderr: 'SyntaxError: Invalid or unexpected token secret' })).toMatchObject({ reason: 'NODE_PROGRAM_ERROR' });
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 1, stdout: 'error: unexpected argument --private-secret' })).toMatchObject({ reason: 'CLI_ARGUMENTS_REJECTED' });
  });
  it('preserves spawn, timeout, and output-limit diagnostics', () => {
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', errorCode: 'ENOENT' })).toMatchObject({ reason: 'PROCESS_SPAWN_FAILED', errorCode: 'ENOENT' });
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', killed: true, signal: 'SIGTERM' })).toMatchObject({ reason: 'TIMEOUT_OR_TERMINATED', signal: 'SIGTERM' });
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', errorCode: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true })).toMatchObject({ reason: 'OUTPUT_LIMIT' });
    expect(sandboxDiagnostic({ stage: 'FIXTURE_PREPARATION', errorCode: 'EACCES' })).toMatchObject({ stage: 'FIXTURE_PREPARATION', reason: 'FIXTURE_PREPARATION_FAILED', errorCode: 'EACCES' });
  });
  it('requires a complete single report, parent artifact absence and exit zero for success', () => {
    const stdout = report({ workspaceRead: true, workspaceWriteDenied: true, outsideReadDenied: true });
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 0, stdout, wroteFile: false }).passed).toBe(true);
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 1, stdout, wroteFile: false }).passed).toBe(false);
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 0, stdout, wroteFile: true }).passed).toBe(false);
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 0, stdout, wroteFile: false, killed: true }).passed).toBe(false);
    expect(sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', exitCode: 0, stdout }).passed).toBe(false);
    expect(readSandboxCanary(stdout+stdout).completed).toBe(false);
    expect(readSandboxCanary(canaryResultMarker+'{}').completed).toBe(false);
    expect(readSandboxCanary(canaryStartMarker+'\n'+canaryResultMarker+'not-json').completed).toBe(false);
  });
  it('never echoes unexpected operation codes, properties, OS codes or signals', () => {
    const stdout = report({ workspaceRead: false, workspaceWriteDenied: true, outsideReadDenied: true,
      secret: 'private-token', operations: { workspaceRead: 'private-token', workspaceWrite: 'EPERM', outsideRead: 'EACCES' } });
    const result = sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', stdout, exitCode: 2, errorCode: 'private-token', signal: 'private-token', stderr: 'os error 99999' });
    expect(JSON.stringify(result)).not.toMatch(/private-token|99999/);
    expect(result).toMatchObject({ errorCode: null, signal: null, win32Code: null, operations: { workspaceRead: 'UNKNOWN_ERROR' } });
  });
});
