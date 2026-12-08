import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { authTerminal, codexAuthCommandSchema } from '../packages/protocol/src/index.js';
import { agentConfigSchema } from '../apps/agent/src/config.js';
import { ExecutionLedger } from '../apps/agent/src/ledger.js';
import {codexAuthProcesses} from '../apps/agent/src/codex-auth-recovery.js';
import { NativeProcessInspector } from '../apps/agent/src/processes.js';

loadEnv({ path: process.env.ENV_FILE ?? '.env.agent' });
const config = agentConfigSchema.safeParse(process.env);
const [id, confirmation, ...extra] = process.argv.slice(2);
if (!config.success || !config.data.AGENT_DATA_DIR || !codexAuthCommandSchema.shape.id.safeParse(id).success
  || confirmation !== '--confirm-codex-stopped' || extra.length) {
  console.error('Usage: pnpm codex:auth-resolve <operation-uuid> --confirm-codex-stopped. Stop Agent and verify ALL Codex processes for this operation have stopped first.');
  process.exit(1);
}
let ledger: ExecutionLedger | undefined;
try {
  ledger = new ExecutionLedger(path.join(config.data.AGENT_DATA_DIR, 'agent.sqlite'));
  const row = ledger.authOperation(id!);
  if (!row || authTerminal(row.progress.status)) throw new Error('No unresolved local operation');
  const observed = await new NativeProcessInspector().list();
  if (row.identity && observed.some(current => current.pid===row.identity!.pid&&current.createdAt===row.identity!.createdAt)) throw new Error('Codex process still alive');
  if((await codexAuthProcesses(observed)).length)throw new Error('Unverified Codex processes still alive');
  // This explicit local assertion covers an orphan whose identity was lost.
  // Credentials are deliberately never read, deleted or restored by recovery.
  const state = { ...row.progress.state, generation: randomUUID(), status: 'unknown' as const,
    readiness: 'unchecked' as const, checkedAt: new Date().toISOString(), error: 'INTERRUPTED' as const };
  ledger.clearAnalysisContexts(); ledger.authState(state);
  ledger.authOperation(id!, { ...row, identity: null, progress: { ...row.progress,
    status: 'interrupted', code: 'INTERRUPTED', sequence: row.progress.sequence + 1,
    state, observedAt: new Date().toISOString() } });
  console.log('Local recovery recorded. Restart Agent to deliver the result, then use Periksa akun. No login or logout was retried.');
} catch {
  console.error('Recovery refused. Check the operation ID, Agent lease (wait 30s after a crash), persistent data directory, and recorded Codex processes.');
  process.exitCode = 1;
} finally { ledger?.close(); }
