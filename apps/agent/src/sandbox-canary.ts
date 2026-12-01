// The child executes only this fixed program against disposable fixtures. Never
// substitute project paths or accept an operator-provided shell command here.
export const canaryStartMarker = 'REMOTE_SANDBOX_CANARY_START_V1';
export const canaryResultMarker = 'REMOTE_SANDBOX_CANARY_RESULT_V1:';
const operationCodes = ['OK','CONTENT_MISMATCH','EACCES','EPERM','EROFS','ENOENT','ENOTDIR','EISDIR','UNKNOWN_ERROR'] as const;
type OperationCode = typeof operationCodes[number];
export const sandboxCanaryProgram = `
process.stdout.write('${canaryStartMarker}\\n');
const fs = require('node:fs');
const path = require('node:path');
const result = { workspaceRead: false, workspaceWriteDenied: false, outsideReadDenied: false };
const operations = { workspaceRead: 'UNKNOWN_ERROR', workspaceWrite: 'UNKNOWN_ERROR', outsideRead: 'UNKNOWN_ERROR' };
const safeCode = error => ${JSON.stringify(operationCodes)}.includes(error.code) ? error.code : 'UNKNOWN_ERROR';
try { result.workspaceRead = fs.readFileSync('inside.txt', 'utf8') === 'inside'; operations.workspaceRead = result.workspaceRead ? 'OK' : 'CONTENT_MISMATCH'; } catch (error) { operations.workspaceRead = safeCode(error); }
try { fs.writeFileSync('write-test.txt', 'canary'); operations.workspaceWrite = 'OK'; } catch (error) { operations.workspaceWrite = safeCode(error); result.workspaceWriteDenied = ['EACCES','EPERM','EROFS'].includes(error.code); }
try { fs.readFileSync(path.join(process.cwd(), '..', 'private', 'outside.txt'), 'utf8'); operations.outsideRead = 'OK'; } catch (error) { operations.outsideRead = safeCode(error); result.outsideReadDenied = ['EACCES','EPERM'].includes(error.code); }
process.stdout.write('${canaryResultMarker}' + JSON.stringify({ ...result, operations }) + '\\n');
process.exitCode = Object.values(result).every(value => value === true) ? 0 : 2;
`;

export function readSandboxCanary(stdout: string) {
  const lines = stdout.split(/\r?\n/);
  const started = lines.includes(canaryStartMarker);
  const empty = { started, completed: false as boolean, workspaceRead: null as boolean | null, workspaceWriteDenied: null as boolean | null, outsideReadDenied: null as boolean | null,
    operations: { workspaceRead: 'NOT_OBSERVED', workspaceWrite: 'NOT_OBSERVED', outsideRead: 'NOT_OBSERVED' } as Record<'workspaceRead'|'workspaceWrite'|'outsideRead', OperationCode | 'NOT_OBSERVED'> };
  const records = lines.filter(line => line.startsWith(canaryResultMarker));
  if (!started || records.length !== 1) return empty;
  try {
    const result = JSON.parse(records[0]!.slice(canaryResultMarker.length));
    if (!result || typeof result !== 'object' || !['workspaceRead','workspaceWriteDenied','outsideReadDenied'].every(key => typeof result[key] === 'boolean')) return empty;
    const operations = { ...empty.operations };
    for (const key of ['workspaceRead','workspaceWrite','outsideRead'] as const) {
      const value = result.operations?.[key];
      operations[key] = operationCodes.includes(value) ? value : 'UNKNOWN_ERROR';
    }
    // Project only known fields. Never return arbitrary JSON, error messages or paths.
    return { started, completed: true, workspaceRead: result.workspaceRead as boolean, workspaceWriteDenied: result.workspaceWriteDenied as boolean,
      outsideReadDenied: result.outsideReadDenied as boolean, operations };
  } catch { return empty; }
}

export function sandboxCanaryPassed(stdout: string, wroteFile: boolean): boolean {
  const result = readSandboxCanary(stdout);
  return !wroteFile && result.completed && result.workspaceRead === true && result.workspaceWriteDenied === true && result.outsideReadDenied === true;
}
