import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { createDatabase, verifyDatabase } from '../apps/controller/src/database.js';
import { MySqlTaskStore } from '../apps/controller/src/task-store.js';

const [id,confirmation,...extra] = process.argv.slice(2);
if (!id || !/^[a-f0-9-]{36}$/i.test(id) || confirmation !== '--confirm-tree-stopped' || extra.length) {
  console.error('Usage: pnpm tasks:resolve <task-uuid> --confirm-tree-stopped. First stop Agent, verify the entire target worker tree is stopped, and complete local ledger recovery.');
  process.exit(1);
}
loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../.env',import.meta.url)) });
const database = createDatabase();
try {
  await verifyDatabase(database);
  await new MySqlTaskStore(database).resolveUnknown(id);
  console.log('Unknown task closed as failed with an administrative audit record. No task retried.');
} catch {
  console.error('Correction refused. Check database access/schema and that the task is still unknown. Raw error omitted.');
  process.exitCode = 1;
} finally { await database.end(); }
