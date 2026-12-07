import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { createDatabase, migrateDatabase, verifyDatabase } from '../apps/controller/src/database.js';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../.env',import.meta.url)) });
const database = createDatabase();
try {
  if (process.argv.includes('--migrate')) await migrateDatabase(database);
  await verifyDatabase(database);
  console.log('MySQL schema ready: raa_* tables, migrations 1–10. Existing database/data retained.');
} catch (error) {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'SCHEMA_OR_CONNECTION_ERROR';
  console.error(`Database operation failed (${/^[A-Z0-9_]+$/.test(code) ? code : 'DATABASE_ERROR'}). Credentials/raw SQL error omitted.`);
  process.exitCode = 1;
} finally { await database.end(); }
