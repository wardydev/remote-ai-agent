import { describe, expect, it } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import { analysisWorkspaceRoot, windowsAnalysisDenyPaths, windowsAnalysisFilesystem } from '../apps/agent/src/analysis-paths.js';
import { analysisArguments, codexExecutionConfigSchema } from '../apps/agent/src/codex-execution.js';
import { classifyAnalysisFailure } from '../apps/agent/src/analysis-diagnostics.js';

const env = { USERPROFILE: 'C:\\Users\\Operator', CODEX_HOME: 'C:\\Users\\Operator\\.codex', AGENT_DATA_DIR: 'C:\\private\\agent',
  CODEX_ANALYSIS_DENY_PATHS: '["C:/extra-private"]' };
const context = { workspace: 'C:\\scratch\\turn-1', privatePaths: ['C:\\live-project'] };
const exists = (value: string) => !value.startsWith('\\') && !value.endsWith('.credentials.json');
describe('Windows elevated analysis profile', () => {
  it('permits root reads without writes and denies existing credential/live-project/data paths', () => {
    const denied = windowsAnalysisDenyPaths(env, context, exists);
    expect(denied).toEqual(expect.arrayContaining(['C:\\private\\agent','C:\\live-project','C:\\extra-private',
      'C:\\Users\\Operator\\.ssh','C:\\Users\\Operator\\.aws','C:\\Users\\Operator\\.codex\\auth.json','C:\\Users\\Operator\\.codex\\config.toml','C:\\Users\\Operator\\.codex\\.sandbox-secrets']));
    expect(denied).not.toContain('C:\\Users\\Operator\\.codex\\.credentials.json');
    const filesystem = windowsAnalysisFilesystem(env, context, exists);
    expect(filesystem).toContain('\":root\"=\"read\"'); expect(filesystem).not.toContain('=\"write\"');
    expect(filesystem).toContain(JSON.stringify('C:\\private\\agent')+'=\"deny\"');
    expect(filesystem).not.toContain('\":root\"=\"deny\"');
  });
  it('rejects protected ancestors of the active snapshot and a filesystem-root deny', () => {
    expect(() => windowsAnalysisDenyPaths(env, {workspace:'C:\\private\\agent\\turn-1'}, exists)).toThrow('WORKSPACE_INSIDE_PRIVATE_PATH');
    expect(() => windowsAnalysisDenyPaths({...env,CODEX_ANALYSIS_DENY_PATHS:'["C:/"]'}, context, exists)).toThrow('DENIED_FILESYSTEM_ROOT');
    expect(() => windowsAnalysisDenyPaths({...env,CODEX_ANALYSIS_DENY_PATHS:'["relative"]'},context,exists)).toThrow('INVALID_ANALYSIS_DENY_PATHS');
  });
  it('does not turn nonexistent sensitive files into ACL sentinel directories', () => {
    expect(windowsAnalysisDenyPaths(env,context,()=>false)).toEqual([]);
  });
  it('serializes quotes/backslashes in a private path as TOML data, not CLI config', () => {
    const filesystem = windowsAnalysisFilesystem({...env,CODEX_ANALYSIS_DENY_PATHS:JSON.stringify(['C:\\private "quoted"'])},context,exists);
    expect(filesystem).toContain(JSON.stringify('C:\\private "quoted"')+'=\"deny\"');
  });
  it('retains restricted root reads for MXC and POSIX; never chooses a backend fallback', () => {
    expect(analysisArguments(undefined,{CODEX_WINDOWS_SANDBOX:'mxc'},'win32').join(' ')).toContain('\":root\"=\"deny\"');
    expect(analysisArguments(undefined,{},'darwin').join(' ')).toContain('\":root\"=\"deny\"');
  });
  it('places the default Windows snapshot root outside Agent data and keeps it stable per installation', () => {
    const data = path.join(os.tmpdir(), 'private-agent-data');
    const root = analysisWorkspaceRoot(data,{});
    expect(root.startsWith(data+path.sep)).toBe(false); expect(root).toBe(analysisWorkspaceRoot(data,{}));
    expect(root).not.toBe(analysisWorkspaceRoot(data+'2',{}));
    expect(() => analysisWorkspaceRoot(data,{CODEX_ANALYSIS_WORKSPACE_DIR:'relative'})).toThrow('INVALID_ANALYSIS_WORKSPACE');
  });
  it('recognizes the confirmed native conflict without exposing the raw stderr', () => {
    expect(classifyAnalysisFailure({exitCode:1,diagnostics:'windows sandbox failed: elevated Windows sandbox requires effective `:root` read access'}).reason).toBe('SANDBOX_UNSUPPORTED');
  });
  it('rejects malformed and relative private-path configuration safely', () => {
    expect(codexExecutionConfigSchema.safeParse({CODEX_ANALYSIS_DENY_PATHS:'not-json'}).success).toBe(false);
    expect(codexExecutionConfigSchema.safeParse({CODEX_ANALYSIS_DENY_PATHS:'["relative"]'}).success).toBe(false);
    expect(codexExecutionConfigSchema.safeParse({CODEX_ANALYSIS_DENY_PATHS:'["C:/private"]'}).success).toBe(true);
  });
});
