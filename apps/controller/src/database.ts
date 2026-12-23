import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import mysql, { type Pool, type RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';

export const databaseConfigSchema = z.object({
  MYSQL_HOST: z.string().default('127.0.0.1'), MYSQL_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
  MYSQL_USER: z.string().default('root'), MYSQL_PASSWORD: z.string().default(''), MYSQL_DATABASE: z.string().default('remote_ai_agent'),
});
export function createDatabase(env: NodeJS.ProcessEnv = process.env): Pool {
  const config = databaseConfigSchema.parse(env);
  return mysql.createPool({ host: config.MYSQL_HOST, port: config.MYSQL_PORT, user: config.MYSQL_USER,
    password: config.MYSQL_PASSWORD, database: config.MYSQL_DATABASE, connectionLimit: 4, queueLimit: 64,
    connectTimeout: 5000, charset: 'utf8mb4', timezone: 'Z', supportBigNumbers: true, bigNumberStrings: true,
  });
}
export async function migrateDatabase(pool: Pool): Promise<void> {
  const connection = await pool.getConnection();
  let locked = false;
  try {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT GET_LOCK('remote_ai_agent:migrations',10) AS locked");
    if (Number(rows[0]?.locked) !== 1) throw new Error('Migration lock unavailable');
    locked = true;
    await connection.query(`CREATE TABLE IF NOT EXISTS raa_schema_migrations (
      version INT PRIMARY KEY, checksum CHAR(64) NOT NULL, applied_at BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    // The same relative depth works from src/ and compiled dist/.
    for (const [version,filename] of [[1,'0001_tasks.sql'],[2,'0002_ai_integration.sql'],[3,'0003_dashboard.sql'],[4,'0004_codex_auth.sql'],[5,'0005_voice.sql'],[6,'0006_conversation_memory.sql'],[7,'0007_agent_loop.sql'],[8,'0008_mini_app.sql'],[9,'0009_workspaces.sql'],[10,'0010_workspace_receipts.sql'],[11,'0011_codex_auth_groups.sql'],[12,'0012_mini_session_management.sql'],[13,'0013_mini_resume_delete.sql']] as const) {
      const sql = await readFile(new URL('../../../migrations/'+filename, import.meta.url), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const [applied] = await connection.execute<RowDataPacket[]>('SELECT checksum FROM raa_schema_migrations WHERE version=?',[version]);
      if (applied.length) {
        if (applied[0]!.checksum !== checksum) throw new Error('Migration checksum mismatch');
        continue;
      }
      // MySQL DDL commits implicitly. Individual CREATEs are re-runnable; record
      // the migration only when every statement has succeeded. Never drop data.
      for (const statement of sql.split(';').map(value => value.trim()).filter(Boolean)) {
        if (statement.startsWith('ALTER TABLE raa_tasks ADD COLUMN cancel_requested')) {
          const [columns] = await connection.query<RowDataPacket[]>("SHOW COLUMNS FROM raa_tasks LIKE 'cancel_requested'");
          if (columns.length) continue;
        }
        if(statement.startsWith('ALTER TABLE raa_audit_logs ADD COLUMN codex_auth_operation_id')){
          const [columns]=await connection.query<RowDataPacket[]>("SHOW COLUMNS FROM raa_audit_logs LIKE 'codex_auth_operation_id'");if(columns.length)continue;
        }
        if(statement.startsWith('ALTER TABLE raa_codex_auth_operations ADD COLUMN transfer_json')){const [columns]=await connection.query<RowDataPacket[]>("SHOW COLUMNS FROM raa_codex_auth_operations LIKE 'transfer_json'");if(columns.length)continue;}
        const miniColumn=/^ALTER TABLE raa_mini_sessions ADD COLUMN (title|archived|terminal_status|terminal_sequence) /.exec(statement)?.[1];
        if(miniColumn){const [columns]=await connection.query<RowDataPacket[]>('SHOW COLUMNS FROM raa_mini_sessions LIKE ?',[miniColumn]);if(columns.length)continue;}
        const usageColumn = /^ALTER TABLE raa_ai_usage ADD COLUMN (audio_seconds|voice_message_id) /.exec(statement)?.[1];
        if (usageColumn) {
          const [columns] = await connection.query<RowDataPacket[]>('SHOW COLUMNS FROM raa_ai_usage LIKE ?', [usageColumn]);
          if (columns.length) continue;
        }
        await connection.query(statement);
      }
      await connection.execute('INSERT INTO raa_schema_migrations VALUES(?,?,?)', [version,checksum, Date.now()]);
    }
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK('remote_ai_agent:migrations')").catch(() => {});
    connection.release();
  }
}
export async function verifyDatabase(pool: Pool): Promise<void> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT MAX(version) AS version FROM raa_schema_migrations');
  if (Number(rows[0]?.version) !== 13) throw new Error('Migration version mismatch');
  await pool.query('SELECT audio_seconds,voice_message_id FROM raa_ai_usage LIMIT 0');
  await pool.query('SELECT title,archived,terminal_status,terminal_sequence FROM raa_mini_sessions LIMIT 0');
  await pool.query('SELECT transfer_json FROM raa_codex_auth_operations LIMIT 0');
  await pool.query('SELECT cancel_requested FROM raa_tasks LIMIT 0');
  await pool.query('SELECT codex_auth_operation_id FROM raa_audit_logs LIMIT 0');
  for (const table of ['raa_mini_logins','raa_mini_deletions','raa_codex_auth_groups','raa_workspace_receipts','raa_workspace_operations','raa_backend_connections','raa_mini_sessions','raa_mini_packets','raa_mini_commands','raa_mini_artifacts','raa_agent_runs','raa_agent_steps','raa_dialogue_state','raa_dialogue_messages','raa_agents','raa_projects','raa_scripts','raa_tasks','raa_task_events','raa_approvals','raa_audit_logs','raa_conversations','raa_ai_usage','raa_registry_changes','raa_codex_auth_state','raa_codex_auth_operations','raa_voice_messages']) {
    await pool.query(`SELECT 1 FROM ${table} LIMIT 0`);
  }
}
