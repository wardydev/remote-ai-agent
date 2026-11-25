import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { agentConfigSchema } from './config.js';
import { startAgent } from './client.js';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../../../.env', import.meta.url)) });
const parsed = agentConfigSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid configuration fields:', parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  process.exit(1);
}
const agent = startAgent(parsed.data);
process.once('SIGINT', () => agent.stop());
process.once('SIGTERM', () => agent.stop());
