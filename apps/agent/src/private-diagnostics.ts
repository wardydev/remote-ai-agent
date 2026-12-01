import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmodSync } from 'node:fs';

type Run = (executable: string, args: string[]) => Promise<{ stdout: string }>;
const runCommand: Run = (executable, args) => promisify(execFile)(executable, args, { windowsHide: true, timeout: 5000, maxBuffer: 16384 });

// mode 0700 alone does not restrict inherited NTFS ACLs. Apply an ACL only to
// this newly-created diagnostics directory before storing any raw error text.
export async function secureDiagnosticDirectory(directory: string, platform: NodeJS.Platform = process.platform, run: Run = runCommand): Promise<void> {
  if (platform !== 'win32') { chmodSync(directory, 0o700); return; }
  const result = await run('powershell.exe', ['-NoProfile','-NonInteractive','-Command','[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value']);
  const sid = result.stdout.trim();
  if (!/^S-1-5-(?:\d+-){1,14}\d+$/.test(sid)) throw new Error('IDENTITY_UNAVAILABLE');
  await run('icacls.exe', [directory, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F']);
}
