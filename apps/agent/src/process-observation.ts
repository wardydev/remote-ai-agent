import type { TaskResult } from '@remote/protocol';
import type { ManagedProcess, ProcessIdentity } from './ledger.js';
import { sameProcess } from './processes.js';

// Observation never adopts a listener, rewrites the ledger or infers a safe
// restart from the absence of a root PID. A detached descendant may still live.
export function observeManagedProcess(managed: ManagedProcess | undefined,list: ProcessIdentity[]): TaskResult {
  if (!managed) return { code: 'STATUS',processStatus: 'stopped',text: 'Diagnostik: NOT_MANAGED. Belum ada proses tercatat milik Agent; ini bukan status proses manual.' };
  if (managed.status === 'stopped') return { code: 'STATUS',processStatus: 'stopped',text: 'Diagnostik: LEDGER_STOPPED. Proses milik Agent tercatat sudah dihentikan.' };
  if (!managed.identity) return { code: 'PROCESS_UNKNOWN',processStatus: 'unknown',text: 'Diagnostik: PID_NOT_RECORDED. Identitas proses belum tersimpan, mungkin interupsi saat spawn; proses tidak dijalankan ulang otomatis.' };
  const root = list.find(value => value.pid === managed.identity!.pid);
  if (root && sameProcess(root,managed.identity)) return { code: 'STATUS',processStatus: 'running',pid: root.pid };
  if (root) return { code: 'PROCESS_UNKNOWN',processStatus: 'unknown',text: `Diagnostik: PID_IDENTITY_CHANGED. PID ${root.pid} ditemukan, tetapi waktu pembuatan atau executable berbeda; proses tersebut tidak diambil alih.` };
  const alive = managed.children.filter(child => list.some(value => sameProcess(child,value)));
  return alive.length ? { code: 'PROCESS_UNKNOWN',processStatus: 'unknown',text: `Diagnostik: ROOT_EXITED_CHILDREN_ALIVE. Root PID ${managed.identity.pid} tidak ditemukan; child tercatat masih hidup: ${alive.slice(0,16).map(value => value.pid).join(', ')}.` }
    : { code: 'PROCESS_UNKNOWN',processStatus: 'unknown',text: `Diagnostik: ROOT_NOT_FOUND_TREE_UNVERIFIED. Root PID ${managed.identity.pid} dan child tercatat tidak ditemukan; belum membuktikan semua turunan berhenti.` };
}
