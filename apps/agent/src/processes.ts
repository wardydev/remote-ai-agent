import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import {readlink} from 'node:fs/promises';
import type { ProcessIdentity } from './ledger.js';

const execute = promisify(execFile);
export interface ProcessInspector {
  list(): Promise<ProcessIdentity[]>;
  stopTree(root: ProcessIdentity, children: ProcessIdentity[]): Promise<void>;
  listeningPids?(port: number): Promise<number[]>;
}
export function sameProcess(a: ProcessIdentity, b: ProcessIdentity): boolean {
  const filename = (value: string) => process.platform === 'win32' ? path.normalize(value).toLowerCase() : value;
  return a.pid === b.pid && a.createdAt === b.createdAt && filename(a.executable) === filename(b.executable);
}
export function descendants(root: ProcessIdentity, list: ProcessIdentity[]): ProcessIdentity[] {
  const found = new Set([root.pid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const value of list) if (!found.has(value.pid) && found.has(value.parentPid)) { found.add(value.pid); changed = true; }
  }
  return list.filter(value => value.pid !== root.pid && found.has(value.pid));
}
// Fixed local diagnostics only. No Telegram text, paths, prompts, or args are
// interpolated into PowerShell. Process names/command lines are never logged.
const windowsSnapshot = "$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -gt 0 -and $_.CreationDate -and $_.ExecutablePath } | ForEach-Object { [PSCustomObject]@{pid=[int]$_.ProcessId; parentPid=[int]$_.ParentProcessId; createdAt=$_.CreationDate.ToUniversalTime().ToString('o'); executable=$_.ExecutablePath} }) | ConvertTo-Json -Compress";
export class NativeProcessInspector implements ProcessInspector {
  async listeningPids(port: number): Promise<number[]> {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
    if (process.platform === 'win32') {
      const shell = path.join(process.env.SystemRoot ?? 'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const command = `$ErrorActionPreference='Stop'; @(Get-NetTCPConnection -ErrorAction Stop | Where-Object { $_.State -eq 'Listen' -and $_.LocalPort -eq ${port} } | Select-Object -ExpandProperty OwningProcess -Unique) | ConvertTo-Json -Compress`;
      const { stdout } = await execute(shell,['-NoProfile','-NonInteractive','-Command',command],{ timeout: 10_000,maxBuffer: 16_384,windowsHide: true });
      if (!stdout.trim()) return [];
      const value: unknown = JSON.parse(stdout.replace(/^\uFEFF/,''));
      return (Array.isArray(value) ? value : [value]).filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0);
    }
    try {
      const { stdout } = await execute('lsof',['-nP',`-iTCP:${port}`,'-sTCP:LISTEN','-Fp'],{ timeout: 5000,maxBuffer: 16_384 });
      return [...new Set(stdout.split('\n').filter(line => /^p\d+$/.test(line)).map(line => Number(line.slice(1))))];
    } catch (error) { if ((error as { code?: unknown }).code === 1) return []; throw error; }
  }
  async list(): Promise<ProcessIdentity[]> {
    if (process.platform === 'win32') {
      const shell = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const { stdout } = await execute(shell, ['-NoProfile', '-NonInteractive', '-Command', windowsSnapshot], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
      const values: unknown = JSON.parse(stdout.replace(/^\uFEFF/, ''));
      if (!Array.isArray(values)) throw new Error('Process inspection failed');
      return values.filter((value): value is ProcessIdentity => !!value && typeof value === 'object'
        && Number.isInteger(value.pid) && value.pid > 0 && Number.isInteger(value.parentPid)
        && typeof value.createdAt === 'string' && !!value.createdAt && typeof value.executable === 'string' && !!value.executable);
    }
    const { stdout } = await execute('ps', ['-axo', 'pid=,ppid=,lstart=,comm='], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } });
    const rows=stdout.split('\n').flatMap(line => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.{24})\s+(.+?)\s*$/.exec(line);
      return match ? [{ pid: Number(match[1]), parentPid: Number(match[2]), createdAt: match[3]!, executable: match[4]! }] : [];
    });
    // Linux ps comm is a basename, not an executable path. /proc supplies the
    // executable that actually owns this PID, including npm execve transitions.
    if(process.platform==='linux')return linuxExecutablePaths(rows);
    return rows;
  }
  async stopTree(root: ProcessIdentity, children: ProcessIdentity[]): Promise<void> {
    const current = await this.list();
    const targets = [...children].reverse().concat(root);
    const rootNow = current.find(value => sameProcess(value, root));
    if (process.platform === 'win32' && rootNow) {
      await execute(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'taskkill.exe'), ['/PID', String(root.pid), '/T', '/F'], { timeout: 10_000, windowsHide: true, maxBuffer: 64_000 });
    } else {
      for (const target of targets) if (current.some(value => sameProcess(value, target))) {
        try { process.kill(target.pid, 'SIGTERM'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
      }
    }
    // Re-check identities, not just PIDs. Never report stopped until all captured
    // members are absent. Unknown/orphaned trees remain blocked for inspection.
    for (let attempt = 0; attempt < 15; attempt++) {
      const observed = await this.list();
      if (!targets.some(target => observed.some(value => value.pid===target.pid&&value.createdAt===target.createdAt))) return;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error('Process tree stop unverified');
  }
}

export async function linuxExecutablePaths(rows:ProcessIdentity[],resolve=(pid:number)=>readlink(`/proc/${pid}/exe`)):Promise<ProcessIdentity[]> {
 const result:ProcessIdentity[]=[];
 for(let offset=0;offset<rows.length;offset+=32){
  const batch=await Promise.all(rows.slice(offset,offset+32).map(async row=>{
   try{return{...row,executable:await resolve(row.pid)};}
   catch(error){const code=(error as NodeJS.ErrnoException).code;
    if(code==='ENOENT'||code==='ESRCH')return undefined; // Exited process or kernel thread.
    if(code==='EACCES'||code==='EPERM')return row; // Unverified name cannot match an owned absolute path.
    throw new Error('PROCESS_INSPECTION_DENIED');
   }
  }));result.push(...batch.filter((row):row is ProcessIdentity=>!!row));
 }
 return result;
}
