import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { resourceId } from '../packages/protocol/src/index.js';
import type { ManagedProcess } from '../apps/agent/src/ledger.js';
import { ScriptRegistry } from '../apps/agent/src/script-registry.js';
import { NativeProcessInspector, descendants, sameProcess } from '../apps/agent/src/processes.js';
import { observeManagedProcess } from '../apps/agent/src/process-observation.js';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../.env.agent',import.meta.url)) });
const [key,...extra] = process.argv.slice(2); const parts = key?.split('/') ?? [];
if (extra.length || parts.length !== 2 || !parts.every(value => resourceId.safeParse(value).success)
  || !process.env.AGENT_DATA_DIR || !path.isAbsolute(process.env.AGENT_DATA_DIR) || !process.env.SCRIPT_REGISTRY_FILE) {
  console.error('Usage: pnpm worker:inspect <project>/<script>, using the Agent .env.agent. Read-only: Agent can remain running.'); process.exit(1);
}
let db: DatabaseSync | undefined;
try {
  const registry = new ScriptRegistry(process.env.SCRIPT_REGISTRY_FILE);
  const script = registry.get(parts[0]!,parts[1]!); if (!script) throw new Error('Unknown script');
  const file = path.join(process.env.AGENT_DATA_DIR,'agent.sqlite'); if (!existsSync(file)) throw new Error('Existing ledger required');
  // Do not construct ExecutionLedger: that would acquire a lease and mark tasks
  // unknown. This diagnostic only reads existing rows, even with Agent online.
  db = new DatabaseSync(file,{ readOnly: true });
  db.exec('PRAGMA busy_timeout=5000');
  const row = db.prepare('SELECT value FROM managed_processes WHERE script_key=?').get(key!) as { value: string } | undefined;
  const managed: ManagedProcess | undefined = row ? JSON.parse(row.value) : undefined;
  const inspector = new NativeProcessInspector();
  let observed: Awaited<ReturnType<typeof inspector.list>> = []; let inspectionError: string | undefined;
  try { observed = await inspector.list(); } catch { inspectionError = 'OS_INSPECTION_FAILED'; }
  const identity = managed?.identity; const current = identity ? observed.find(value => value.pid === identity.pid) : undefined;
  const rootMatched = !!(identity && current && sameProcess(identity,current));
  const owned = rootMatched ? [identity!,...descendants(identity!,observed)].map(value => value.pid) : [];
  const children = (managed?.children ?? []).filter(child => observed.some(value => sameProcess(child,value)));
  let port: object | undefined;
  if (script.health) {
    try {
      const pids = await inspector.listeningPids(script.health.port);
      port = { number: script.health.port,listeningPids: pids,ownedByVerifiedRoot: inspectionError ? null : rootMatched && pids.length > 0 && pids.every(id => owned.includes(id)) };
    } catch { port = { number: script.health.port,error: 'PORT_INSPECTION_FAILED' }; }
  }
  const tasks = db.prepare("SELECT id,action,status FROM execution_ledger WHERE script_key=? AND status IN ('accepted','running','unknown') ORDER BY rowid DESC LIMIT 20").all(key!);
  console.log(JSON.stringify({ target: key,ledgerStatus: managed?.status ?? 'unmanaged',
    observation: inspectionError ? { code: inspectionError } : observeManagedProcess(managed,observed),
    expectedRoot: identity ? { pid: identity.pid,createdAt: identity.createdAt } : null,
    currentRoot: current ? { pid: current.pid,parentPid: current.parentPid,createdAt: current.createdAt,identityMatched: rootMatched } : null,
    capturedChildrenAlive: children.map(value => value.pid),configurationMatches: !!managed?.configurationHash && managed.configurationHash === registry.fingerprint(parts[0]!,parts[1]!),
    port,unfinishedTasks: tasks,
  },null,2));
} catch { console.error('Read-only inspection failed. Check existing Agent data directory, registry, file permissions, and Node >=22.17. No process/task was changed.'); process.exitCode = 1; }
finally { db?.close(); }
