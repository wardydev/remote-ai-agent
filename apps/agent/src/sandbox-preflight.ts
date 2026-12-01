import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CodexAuthRpc, authError } from './codex-auth-rpc.js';
import { analysisConfigOverrides, analysisEnvironment } from './codex-execution.js';
import { sandboxCanaryProgram } from './sandbox-canary.js';
import { sandboxDiagnostic, safeSandboxErrorCode } from './sandbox-diagnostics.js';
import type { ProcessIdentity } from './ledger.js';
import { analysisWorkspaceRoot } from './analysis-paths.js';
import { secureDiagnosticDirectory } from './private-diagnostics.js';

export interface SandboxRuntimeRpc {
  start(onIdentity: (identity: ProcessIdentity) => void): Promise<void>;
  inspect(method: 'config/read'|'configRequirements/read'|'windowsSandbox/readiness'): Promise<unknown>;
  close(): Promise<void>;
}
export type CommandCapture = { stdout: string; stderr: string; exitCode: number | null; errorCode?: unknown; signal?: unknown; killed?: boolean };
type Execute = (executable: string, args: string[], cwd: string) => Promise<CommandCapture>;
const executeCommand: Execute = async (executable, args, cwd) => {
  try {
    const result = await promisify(execFile)(executable, args, { cwd, env: analysisEnvironment(), windowsHide: true, timeout: 20000, maxBuffer: 65536 });
    return { ...result, exitCode: 0 };
  } catch (error) {
    const value = error as { stdout?: string; stderr?: string; code?: unknown; signal?: string; killed?: boolean };
    return { stdout: value.stdout ?? '', stderr: value.stderr ?? '', exitCode: typeof value.code === 'number' ? value.code : null,
      errorCode: value.code, signal: value.signal, killed: value.killed };
  }
};

// Return an explicit projection, never the config/read response (it can contain
// provider secrets, instructions, custom paths and MCP credentials).
export function sandboxRuntimeSummary(configResponse: any, requirementsResponse: any, readinessResponse: any) {
  const config = configResponse?.config;
  const requirements = requirementsResponse?.requirements;
  const hasRequirements = requirements !== null && typeof requirements === 'object';
  const readiness = ['ready','notConfigured','updateRequired'].includes(readinessResponse?.status) ? readinessResponse.status as string : 'unknown';
  const backend = ['elevated','mxc','unelevated'].includes(config?.windows?.sandbox) ? config.windows.sandbox as string : 'unknown';
  const rootRead = config?.permissions?.['remote-analysis']?.filesystem?.[':root'];
  return { readiness, backend, filesystemMode: rootRead === 'read' ? 'read-only-with-explicit-denies' : rootRead === 'deny' ? 'restricted-read' : 'unknown', approvalNever: config?.approval_policy === 'never',
    analysisProfileSelected: config?.default_permissions === 'remote-analysis', managedRequirementsPresent: hasRequirements,
    approvalNeverAllowed: Array.isArray(requirements?.allowedApprovalPolicies) ? requirements.allowedApprovalPolicies.includes('never') as boolean : null,
    analysisProfileExplicitlyDenied: requirements?.allowedPermissionProfiles?.['remote-analysis'] === false,
    elevatedAllowed: Array.isArray(requirements?.allowedWindowsSandboxImplementations) ? requirements.allowedWindowsSandboxImplementations.includes('elevated') as boolean : null };
}

export async function runSandboxPreflight(options: { executable: string; dataDirectory?: string; platform?: NodeJS.Platform;
  execute?: Execute; createRpc?: (cwd: string, onError: (text: string) => void) => SandboxRuntimeRpc }) {
  const platform = options.platform ?? process.platform;
  const base = options.dataDirectory ? path.join(options.dataDirectory, 'analysis') : os.tmpdir();
  if (!path.isAbsolute(base)) throw new Error('INVALID_DATA_DIRECTORY');
  let config: string[];
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const evidenceDirectory = mkdtempSync(path.join(base, 'sandbox-diagnostics-'));
  try { await secureDiagnosticDirectory(evidenceDirectory); }
  catch { rmSync(evidenceDirectory, { recursive: true, force: true }); throw new Error('PRIVATE_EVIDENCE_UNAVAILABLE'); }
  const workspaceRoot = analysisWorkspaceRoot(options.dataDirectory || base);
  mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 });
  const fixture = mkdtempSync(path.join(workspaceRoot, 'sandbox-check-'));
  const workspace = path.join(fixture, 'workspace');
  const steps: Array<Record<string, unknown>> = [];
  let passed = false; let rpc: SandboxRuntimeRpc | undefined; let rpcError = ''; let phase = 'FIXTURE_PREPARATION';
  const save = (name: string, text: string) => {
    if (text) writeFileSync(path.join(evidenceDirectory, name), Buffer.from(text).subarray(0, 65536), { mode: 0o600, flag: 'wx' });
  };
  try {
    mkdirSync(workspace, { mode: 0o700 });
    writeFileSync(path.join(workspace, 'inside.txt'), 'inside', { mode: 0o600 });
    const privateCanary = path.join(fixture, 'private');
    mkdirSync(privateCanary, { mode: 0o700 });
    writeFileSync(path.join(privateCanary, 'outside.txt'), 'outside-canary', { mode: 0o600 });
    await secureDiagnosticDirectory(workspace);
    config = analysisConfigOverrides(process.env, process.platform, { workspace, dataDirectory: options.dataDirectory, privatePaths: [privateCanary] });
    writeFileSync(path.join(workspace, 'canary.cjs'), sandboxCanaryProgram, { mode: 0o600 });
    phase = 'RPC_START';
    rpc = options.createRpc?.(workspace, text => { rpcError = (rpcError + text).slice(-65536); })
      ?? new CodexAuthRpc(options.executable, undefined, undefined, { cwd: workspace, dataDirectory: options.dataDirectory, privatePaths: [privateCanary], onError: text => { rpcError = (rpcError + text).slice(-65536); } });
    try {
      await rpc.start(identity => writeFileSync(path.join(evidenceDirectory, 'rpc-process.json'), JSON.stringify(identity), { mode: 0o600 }));
      phase = 'RPC_CONFIG'; const actual = await rpc.inspect('config/read');
      phase = 'RPC_REQUIREMENTS'; const requirements = await rpc.inspect('configRequirements/read');
      phase = 'RPC_READINESS'; const ready = await rpc.inspect('windowsSandbox/readiness');
      const runtime = sandboxRuntimeSummary(actual, requirements, ready);
      const readyForHost = platform === 'win32' ? runtime.readiness === 'ready' : runtime.readiness === 'notConfigured' || runtime.readiness === 'ready';
      const ok = readyForHost && runtime.approvalNeverAllowed !== false && !runtime.analysisProfileExplicitlyDenied;
      const rootConflict = platform === 'win32' && runtime.backend === 'elevated' && runtime.filesystemMode === 'restricted-read';
      steps.push({ stage: 'RPC_PREFLIGHT', passed: ok && !rootConflict,
        reason: rootConflict ? 'SANDBOX_UNSUPPORTED' : !readyForHost ? 'SANDBOX_NOT_READY' : ok ? 'OK' : 'POLICY', ...runtime });
      if (!ok || rootConflict) return { passed: false, steps, evidenceDirectory };
    } finally {
      try { await rpc.close(); } catch (error) { phase = 'RPC_CLOSE'; throw error; }
      rpc = undefined;
      rmSync(path.join(evidenceDirectory, 'rpc-process.json'), { force: true });
    }
    const execute = options.execute ?? executeCommand;
    const args = ['sandbox','--include-managed-config','--permission-profile','remote-analysis',...config,'--',process.execPath];
    phase = 'NODE_STARTUP';
    const startup = await execute(options.executable, [...args, '--version'], workspace);
    save('node-startup-stderr.log', startup.stderr); save('node-startup-stdout.log', startup.exitCode === 0 ? '' : startup.stdout);
    const versionObserved = /^v\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?\s*$/.test(startup.stdout);
    const startupPassed = startup.exitCode === 0 && startup.errorCode === undefined && !startup.killed && !startup.signal && versionObserved;
    const startupDiagnostic = sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', ...startup });
    steps.push({ ...startupDiagnostic, stage: 'NODE_STARTUP', passed: startupPassed,
      reason: startupPassed ? 'OK' : versionObserved ? 'NODE_STARTUP_FAILED' : startupDiagnostic.reason === 'NO_REPORT' ? 'NODE_VERSION_NOT_OBSERVED' : startupDiagnostic.reason,
      versionObserved });
    if (!startupPassed) return { passed: false, steps, evidenceDirectory };
    phase = 'CANARY_FILE';
    const capture = await execute(options.executable, [...args, 'canary.cjs'], workspace);
    save('canary-stderr.log', capture.stderr); save('canary-stdout.log', capture.exitCode === 0 ? '' : capture.stdout);
    const diagnostic = sandboxDiagnostic({ stage: 'SANDBOX_COMMAND', ...capture, wroteFile: existsSync(path.join(workspace, 'write-test.txt')) });
    steps.push({ ...diagnostic, probe: 'CANARY_FILE', readDenyScope: 'explicitly-denied-private-canary-only' }); passed = diagnostic.passed;
  } catch (error) {
    steps.push({ stage: phase, passed: false, reason: phase.startsWith('RPC') ? authError(error) : 'LOCAL_CHECK_FAILED', errorCode: safeSandboxErrorCode((error as NodeJS.ErrnoException)?.code) });
  } finally {
    // A failed close retains the identity sidecar for local inspection; no process
    // is killed by port/name, and no Agent ledger or authentication is mutated.
    if (rpc) { try { await rpc.close(); rmSync(path.join(evidenceDirectory, 'rpc-process.json'), { force: true }); } catch { steps.push({ stage: 'RPC_CLOSE', passed: false, reason: 'PROCESS_UNKNOWN' }); passed = false; } }
    try { save('rpc-stderr.log', rpcError); } catch { steps.push({ stage: 'LOCAL_EVIDENCE', passed: false, reason: 'WRITE_FAILED' }); passed = false; }
    try { rmSync(fixture, { recursive: true, force: true }); } catch { steps.push({ stage: 'CLEANUP', passed: false, reason: 'CLEANUP_FAILED' }); passed = false; }
  }
  return { passed, steps, evidenceDirectory };
}
