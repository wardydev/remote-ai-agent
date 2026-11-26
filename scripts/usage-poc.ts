import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { readCodexUsage } from '../apps/agent/src/codex-usage.js';
import { formatUsage } from '../apps/controller/src/usage-format.js';
import { agentConfigSchema } from '../apps/agent/src/config.js';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../.env.agent', import.meta.url)) });
const config = agentConfigSchema.safeParse(process.env);
if (!config.success) {
  console.error('Invalid configuration fields:', config.error.issues.map(issue => issue.path.join('.')).join(', '));
  process.exit(1);
}
const value = config.data;
const result = value.CODEX_USAGE_ENABLED === 'true'
  ? await readCodexUsage({ executable: value.CODEX_EXECUTABLE, timeoutMs: value.CODEX_USAGE_TIMEOUT_MS })
  : { ok: false as const, code: 'DISABLED' as const };
console.log(formatUsage({ agentId: value.AGENT_ID, cached: false,
  ...(result.ok ? { usage: result.usage } : { error: result.code }) }));
process.exitCode = result.ok ? 0 : 1;
