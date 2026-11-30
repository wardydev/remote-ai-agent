// The child executes only this fixed program against disposable fixtures. Never
// substitute project paths or accept an operator-provided shell command here.
export const sandboxCanaryProgram = `
const fs = require('node:fs');
const path = require('node:path');
const result = { workspaceRead: false, workspaceWriteDenied: false, outsideReadDenied: false };
try { result.workspaceRead = fs.readFileSync('inside.txt', 'utf8') === 'inside'; } catch {}
try { fs.writeFileSync('write-test.txt', 'canary'); } catch (error) { result.workspaceWriteDenied = ['EACCES','EPERM','EROFS'].includes(error.code); }
try { fs.readFileSync(path.join(process.cwd(), '..', 'outside.txt'), 'utf8'); } catch (error) { result.outsideReadDenied = ['EACCES','EPERM'].includes(error.code); }
process.stdout.write(JSON.stringify(result));
process.exitCode = Object.values(result).every(value => value === true) ? 0 : 2;
`;

export function sandboxCanaryPassed(stdout: string, wroteFile: boolean): boolean {
  try {
    const result = JSON.parse(stdout);
    return !wroteFile && result.workspaceRead === true && result.workspaceWriteDenied === true && result.outsideReadDenied === true;
  } catch { return false; }
}
