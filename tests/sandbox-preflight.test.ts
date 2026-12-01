import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { runSandboxPreflight, sandboxRuntimeSummary, type SandboxRuntimeRpc, type CommandCapture } from '../apps/agent/src/sandbox-preflight.js';
import { canaryStartMarker, canaryResultMarker } from '../apps/agent/src/sandbox-canary.js';
import { AuthRpcError } from '../apps/agent/src/codex-auth-rpc.js';

const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture(status = 'ready') {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'preflight-test-')); directories.push(directory);
  const methods: string[] = [];
  const rpc: SandboxRuntimeRpc = { start: vi.fn(async () => {}), close: vi.fn(async () => {}), inspect: vi.fn(async method => {
    methods.push(method);
    if (method === 'config/read') return { config: { approval_policy: 'never', default_permissions: 'remote-analysis', windows: { sandbox: 'elevated' }, permissions: { 'remote-analysis': { filesystem: { ':root': 'read' } } }, secret: 'do-not-publish' } };
    if (method === 'configRequirements/read') return { requirements: null };
    return { status };
  }) };
  const capture = { stdout: `${canaryStartMarker}\n${canaryResultMarker}${JSON.stringify({ workspaceRead: true, workspaceWriteDenied: true, outsideReadDenied: true,
    operations: { workspaceRead: 'OK', workspaceWrite: 'EACCES', outsideRead: 'EPERM' } })}\n`, stderr: '', exitCode: 0 };
  const execute = vi.fn(async (_executable: string, args: string[], cwd: string): Promise<CommandCapture> => {
    expect(args).not.toContain('-e'); expect(args).toContain('permissions.remote-analysis.network.enabled=false');
    expect(args).toContain('permissions.remote-analysis.filesystem={ ":root"="deny", ":minimal"="read", ":workspace_roots"="read" }');
    expect(readFileSync(path.join(cwd, 'canary.cjs'), 'utf8')).toContain(canaryStartMarker);
    return args.at(-1) === '--version' ? { stdout: 'v22.17.0\r\n', stderr: '', exitCode: 0 } : capture;
  });
  const options = { executable: process.execPath, dataDirectory: directory, platform: 'win32' as const, execute,
    createRpc: vi.fn((_cwd: string, _onError: (text: string) => void) => rpc) };
  return { directory, methods, rpc, execute, options };
}
describe('sandbox preflight without model, auth mutations or production processes', () => {
  it('checks RPC, then Node startup, then a file canary using the same restrictive profile', async () => {
    const f = fixture(); const result = await runSandboxPreflight(f.options);
    expect(result.passed).toBe(true);
    expect(result.steps[0]).toMatchObject({filesystemMode:'read-only-with-explicit-denies'});
    expect(result.steps.map(step => step.stage)).toEqual(['RPC_PREFLIGHT','NODE_STARTUP','BOUNDARY_CHECKS']);
    expect(f.methods).toEqual(['config/read','configRequirements/read','windowsSandbox/readiness']);
    expect(f.execute.mock.calls.map(call => call[1].at(-1))).toEqual(['--version','canary.cjs']);
    expect(JSON.stringify(result)).not.toContain('do-not-publish'); expect(f.rpc.close).toHaveBeenCalledOnce();
    expect(existsSync(f.options.createRpc.mock.calls[0]![0])).toBe(false);
    expect(readdirSync(path.join(f.directory, 'analysis')).some(name => name.startsWith('sandbox-check-'))).toBe(false);
  });
  it('rejects the confirmed elevated/root-deny incompatibility before launching Node', async () => {
    const f = fixture();
    f.rpc.inspect = vi.fn(async method => method === 'config/read'
      ? {config:{windows:{sandbox:'elevated'},permissions:{'remote-analysis':{filesystem:{':root':'deny'}}}}}
      : method === 'configRequirements/read' ? {requirements:null} : {status:'ready'});
    const result = await runSandboxPreflight(f.options);
    expect(result.passed).toBe(false); expect(f.execute).not.toHaveBeenCalled();
    expect(result.steps[0]).toMatchObject({reason:'SANDBOX_UNSUPPORTED',filesystemMode:'restricted-read'});
  });
  it('stops before any command when readiness requires setup updates', async () => {
    const f = fixture('updateRequired'); const result = await runSandboxPreflight(f.options);
    expect(result.passed).toBe(false); expect(result.steps[0]).toMatchObject({ readiness: 'updateRequired', passed: false });
    expect(f.execute).not.toHaveBeenCalled(); expect(f.rpc.close).toHaveBeenCalledOnce();
  });
  it('stops on RPC errors and saves only bounded error text locally, not the config response', async () => {
    const f = fixture(); f.options.createRpc.mockImplementation((_cwd, onError) => {
      onError('raw-local-only-secret' + 'x'.repeat(70000));
      f.rpc.inspect = vi.fn(async () => { throw new AuthRpcError('POLICY'); }); return f.rpc;
    });
    const result = await runSandboxPreflight(f.options);
    expect(result.steps[0]).toMatchObject({ stage: 'RPC_CONFIG', reason: 'POLICY' });
    expect(f.execute).not.toHaveBeenCalled(); expect(f.rpc.close).toHaveBeenCalledOnce();
    expect(readFileSync(path.join(result.evidenceDirectory, 'rpc-stderr.log')).length).toBeLessThanOrEqual(65536);
    expect(JSON.stringify(result)).not.toContain('raw-local-only-secret');
  });
  it('stops after Node startup failure and preserves the underlying error locally', async () => {
    const f = fixture(); f.execute.mockResolvedValueOnce({ stdout: '', stderr: 'windows sandbox failed: opaque-local-secret', exitCode: 1 });
    const result = await runSandboxPreflight(f.options);
    expect(result.passed).toBe(false); expect(f.execute).toHaveBeenCalledOnce();
    expect(result.steps[1]).toMatchObject({ stage: 'NODE_STARTUP', passed: false, versionObserved: false });
    expect(readFileSync(path.join(result.evidenceDirectory, 'node-startup-stderr.log'), 'utf8')).toContain('opaque-local-secret');
    expect(JSON.stringify(result)).not.toContain('opaque-local-secret');
  });
  it('fails closed on an unverified RPC close without running sandbox commands', async () => {
    const f = fixture(); f.rpc.close = vi.fn(async () => { throw new AuthRpcError('PROCESS_UNKNOWN'); });
    const result = await runSandboxPreflight(f.options);
    expect(result.passed).toBe(false); expect(f.execute).not.toHaveBeenCalled();
    expect(result.steps).toContainEqual(expect.objectContaining({ stage: 'RPC_CLOSE', reason: 'PROCESS_UNKNOWN' }));
  });
  it('cleans fixture files when command execution throws', async () => {
    const f = fixture(); f.execute.mockRejectedValueOnce(new Error('private failure'));
    const result = await runSandboxPreflight(f.options);
    expect(result.passed).toBe(false); expect(result.steps.at(-1)).toMatchObject({ stage: 'NODE_STARTUP', reason: 'LOCAL_CHECK_FAILED' });
    expect(readdirSync(path.join(f.directory, 'analysis')).some(name => name.startsWith('sandbox-check-'))).toBe(false);
    expect(existsSync(result.evidenceDirectory)).toBe(true);
  });
  it('projects only recognized readiness/config/requirements fields', () => {
    const result = sandboxRuntimeSummary({ config: { windows: { sandbox: 'secret' }, developer_instructions: 'secret', approval_policy: 'never' } },
      { requirements: { modelProviders: { secret: 'secret' }, allowedApprovalPolicies: ['on-request'], allowedPermissionProfiles: { 'remote-analysis': false } } }, { status: 'secret' });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(result).toMatchObject({ readiness: 'unknown', backend: 'unknown', approvalNeverAllowed: false, analysisProfileExplicitlyDenied: true });
  });
});

describe('private local evidence ACL', () => {
  it('uses a validated SID and grants only current user and SYSTEM on the new folder', async () => {
    const { secureDiagnosticDirectory } = await import('../apps/agent/src/private-diagnostics.js');
    const run = vi.fn(async () => ({ stdout: 'S-1-5-21-1-2-3-1000\r\n' }));
    await secureDiagnosticDirectory('C:\\private\\new-diagnostic', 'win32', run);
    expect(run.mock.calls).toHaveLength(2);
    expect((run.mock.calls as unknown as any[][])[1]).toEqual(['icacls.exe', ['C:\\private\\new-diagnostic', '/inheritance:r', '/grant:r', '*S-1-5-21-1-2-3-1000:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F']]);
  });
  it('does not change ACLs if the Windows identity response is malformed', async () => {
    const { secureDiagnosticDirectory } = await import('../apps/agent/src/private-diagnostics.js');
    const run = vi.fn(async () => ({ stdout: 'S-1-5-21 & arbitrary-command' }));
    await expect(secureDiagnosticDirectory('C:\\private\\new-diagnostic', 'win32', run)).rejects.toThrow('IDENTITY_UNAVAILABLE');
    expect(run).toHaveBeenCalledOnce();
  });
});
