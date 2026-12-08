import { randomUUID } from 'node:crypto';
import { config as loadEnv } from 'dotenv';
import { codexAuthCommandSchema,agentIdSchema } from '../packages/protocol/src/index.js';
import type { RowDataPacket, PoolConnection } from 'mysql2/promise';
import { createDatabase } from '../apps/controller/src/database.js';

loadEnv({ path: process.env.ENV_FILE ?? '.env' });
const [id, confirmation, ...extra] = process.argv.slice(2);
const target=extra.length===2&&extra[0]==='--agent-id'?extra[1]:process.env.AGENT_ID;
if (!codexAuthCommandSchema.shape.id.safeParse(id).success || confirmation !== '--confirm-agent-and-codex-stopped' || (extra.length!==0&&!(extra.length===2&&extra[0]==='--agent-id'))
  || !agentIdSchema.safeParse(target).success || !/^[1-9]\d*$/.test(process.env.TELEGRAM_OWNER_ID ?? '')) {
  console.error('Usage: pnpm codex:auth-resolve-controller <operation-uuid> --confirm-agent-and-codex-stopped [--agent-id vps-01]. Stop Controller and target Agent; verify all associated Codex processes are stopped first.');
  process.exit(1);
}
const pool = createDatabase(); let connection: PoolConnection | undefined;
const operationId = id!;
try {
  connection = await pool.getConnection(); await connection.beginTransaction();
  const agent = target!; const actor = process.env.TELEGRAM_OWNER_ID!;
  await connection.execute('SELECT id FROM raa_agents WHERE id=? FOR UPDATE', [agent]);
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT id FROM raa_codex_auth_operations WHERE id=? AND agent_id=? AND actor_id=? AND status=\'unknown\' FOR UPDATE', [operationId, agent, actor]);
  if (!rows.length) throw new Error('No unknown operation');
  const now = Date.now(); const state = { generation: randomUUID(), status: 'unknown', readiness: 'unchecked', checkedAt: new Date(now).toISOString(), error: 'INTERRUPTED' };
  await connection.execute("UPDATE raa_codex_auth_operations SET status='interrupted',code='INTERRUPTED',updated_at=?,finished_at=? WHERE id=?", [now, now, operationId]);
  await connection.execute("UPDATE raa_codex_auth_state SET active_operation_id=NULL,auth_generation=?,status='unknown',readiness='unchecked',account_masked=NULL,account_fingerprint=NULL,plan_type=NULL,state_json=?,checked_at=?,updated_at=? WHERE agent_id=? AND active_operation_id=?", [state.generation, JSON.stringify(state), now, now, agent, operationId]);
  await connection.execute("INSERT INTO raa_audit_logs(actor_id,task_id,action,outcome,created_at,codex_auth_operation_id) VALUES(?,NULL,'codex.auth.local-recovery','operator-confirmed-stopped',?,?)", [actor, now, operationId]);
  await connection.commit();
  console.log('Controller recovery audited. Restore the original Agent data directory when possible; resolve any local pending operation before restarting. Use Periksa akun afterward. No login/logout was replayed.');
} catch {
  await connection?.rollback().catch(() => {}); console.error('Recovery refused. Verify DB access, owner, migration 4 and the unknown operation ID. Raw errors omitted.'); process.exitCode = 1;
} finally { connection?.release(); await pool.end(); }
