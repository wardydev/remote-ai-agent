import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import mysql, { type RowDataPacket } from 'mysql2/promise';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../.env', import.meta.url)) });
const windows = process.platform === 'win32';
let failures = 0;
function report(name: string, success: boolean, detail: string) {
  console.log(`${success ? 'OK' : 'CHECK'} ${name}: ${detail}`);
  if (!success) failures++;
}
const nodeMajor = Number(process.versions.node.split('.')[0]);
report('Node.js', nodeMajor >= 22, process.version);
for (const command of ['git', 'php', 'codex', ...(windows ? [] : ['ngrok'])]) {
  const result = spawnSync(command, ['--version'], { encoding: 'utf8', timeout: 10_000, shell: false });
  // Do not echo external command output; only presence/success is needed.
  report(command, result.status === 0, result.status === 0 ? 'available' : 'not found or version check failed');
}
report('Agent configuration', !!process.env.AGENT_ID && (process.env.AGENT_TOKEN?.length ?? 0) >= 32,
  'values omitted; runtime performs full validation');
report('Workspace config', existsSync(fileURLToPath(new URL('../config/examples/projects.windows.json', import.meta.url))), 'example registry');

// Windows doctor needs no central database or Telegram/provider credentials.
if (!process.argv.includes('--agent')) {
  report('Telegram configuration', !!process.env.TELEGRAM_BOT_TOKEN && !!process.env.TELEGRAM_OWNER_ID,
    'presence only; no Telegram API call');
  report('DeepInfra configuration', !!process.env.DEEPINFRA_API_KEY, 'presence only; no inference request');
  const port = Number(process.env.MYSQL_PORT ?? '3306');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    report('MySQL', false, 'invalid MYSQL_PORT');
  } else {
    let connection: Awaited<ReturnType<typeof mysql.createConnection>> | undefined;
    try {
      connection = await mysql.createConnection({
        host: process.env.MYSQL_HOST ?? '127.0.0.1', port,
        user: process.env.MYSQL_USER ?? 'root', password: process.env.MYSQL_PASSWORD ?? '',
        database: process.env.MYSQL_DATABASE ?? 'remote_ai_agent', connectTimeout: 5_000,
        timezone: 'Z', charset: 'utf8mb4',
      });
      const [rows] = await connection.query<RowDataPacket[]>(
        'SELECT VERSION() AS version, @@port AS port, @@character_set_database AS charset, @@collation_database AS collation',
      );
      const row = rows[0]!;
      report('MySQL', true, `${row.version} / port ${row.port} / ${row.charset} / ${row.collation}`);
      if (!String(row.version).startsWith('8.4.')) console.log('NOTE MySQL differs from PRD 8.4; migrations still need compatibility verification.');
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'CONNECTION_FAILED';
      report('MySQL', false, `connection failed (${code}); no secrets printed`);
    } finally {
      await connection?.end();
    }
  }
}
console.log('Doctor is read-only. Browser session, Codex auth/sandbox, WSS, and provider behavior require the PoC.');
process.exitCode = failures ? 1 : 0;
