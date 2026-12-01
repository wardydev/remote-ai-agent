import { classifyAnalysisFailure } from './analysis-diagnostics.js';
import { readSandboxCanary, sandboxCanaryPassed } from './sandbox-canary.js';

export type SandboxCheckStage = 'CONFIGURATION'|'FIXTURE_PREPARATION'|'EXECUTABLE_RESOLUTION'|'SANDBOX_COMMAND'|'CLEANUP';
const errnoCodes = ['ENOENT','EACCES','EPERM','EINVAL','ENOTDIR','ENOSPC','ERR_CHILD_PROCESS_STDIO_MAXBUFFER','ETIMEDOUT'] as const;
export function safeSandboxErrorCode(value: unknown): string | null {
  return typeof value === 'string' && (errnoCodes as readonly string[]).includes(value) ? value : null;
}

export function sandboxDiagnostic(options: { stage: SandboxCheckStage; stdout?: string; stderr?: string; exitCode?: number | null;
  errorCode?: unknown; signal?: unknown; killed?: boolean; wroteFile?: boolean }) {
  const stdout = options.stdout ?? ''; const stderr = options.stderr ?? '';
  const canary = readSandboxCanary(stdout);
  const passed = options.stage === 'SANDBOX_COMMAND' && options.exitCode === 0 && options.errorCode === undefined && !options.signal && !options.killed
    && options.wroteFile === false && sandboxCanaryPassed(stdout, false);
  const errorCode = safeSandboxErrorCode(options.errorCode);
  const text = (stderr + '\n' + stdout).slice(-131072);
  // Classify BOTH streams: some native Windows errors are written to stdout.
  // Only enums/booleans and recognized OS codes leave this function.
  let reason: string = classifyAnalysisFailure({ exitCode: options.exitCode ?? null, diagnostics: text }).reason;
  if (errorCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') reason = 'OUTPUT_LIMIT';
  else if (options.killed || errorCode === 'ETIMEDOUT') reason = 'TIMEOUT_OR_TERMINATED';
  else if (errorCode && options.stage === 'SANDBOX_COMMAND') reason = 'PROCESS_SPAWN_FAILED';
  else if (/error:.*(?:unexpected argument|required arguments|invalid value)|usage:\s*(?:codex|sandbox)/i.test(text)) reason = 'CLI_ARGUMENTS_REJECTED';
  else if (/SyntaxError:|\bReferenceError:|Cannot find module|bad option:.*(?:-e|--eval)/i.test(text)) reason = 'NODE_PROGRAM_ERROR';
  else if (/system cannot find (?:the )?(?:file|path)|not recognized as.*command|CreateProcess.*(?:failed|error)|filename, directory name, or volume label syntax is incorrect/i.test(text)) reason = 'COMMAND_START_FAILED';
  else if (['PROCESS_EXIT','NO_REPORT'].includes(reason) && /windows sandbox failed:/i.test(text)) reason = 'WINDOWS_SANDBOX_LAUNCH_FAILED';
  if (options.stage !== 'SANDBOX_COMMAND') reason = options.stage === 'CONFIGURATION' ? 'CONFIGURATION' : options.stage === 'FIXTURE_PREPARATION' ? 'FIXTURE_PREPARATION_FAILED' : options.stage === 'CLEANUP' ? 'CLEANUP_FAILED' : 'EXECUTABLE_NOT_FOUND';
  else if (passed) reason = 'OK';
  else if (canary.completed && !sandboxCanaryPassed(stdout, options.wroteFile === true)) reason = 'BOUNDARY_CHECK_FAILED';
  else if (canary.started && !canary.completed && reason === 'PROCESS_EXIT') reason = 'CANARY_RESULT_MISSING';
  const stage = options.stage !== 'SANDBOX_COMMAND' ? options.stage : canary.completed ? 'BOUNDARY_CHECKS' : canary.started ? 'CANARY_EXECUTION' : 'CANARY_START_NOT_OBSERVED';
  const win32 = /(?:os error|win32(?: error)?|windows error)\s*[:=(]?\s*(2|3|5|87|126|193|740|1314|1326|1385)\b/i.exec(text)?.[1];
  return { passed, stage, reason, exitCode: typeof options.exitCode === 'number' && Number.isInteger(options.exitCode) ? options.exitCode : null,
    errorCode, signal: typeof options.signal === 'string' && ['SIGTERM','SIGKILL','SIGABRT','SIGINT'].includes(options.signal) ? options.signal : null,
    win32Code: win32 ? Number(win32) : null, stdoutPresent: stdout.length > 0, stderrPresent: stderr.length > 0,
    canaryStarted: canary.started, canaryCompleted: canary.completed,
    checks: { workspaceRead: canary.workspaceRead, workspaceWriteDenied: canary.workspaceWriteDenied, outsideReadDenied: canary.outsideReadDenied },
    operations: canary.operations, writeArtifactPresent: options.wroteFile ?? null };
}
