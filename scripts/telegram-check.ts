import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { controllerConfigSchema } from '../apps/controller/src/config.js';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../.env', import.meta.url)) });
const config = controllerConfigSchema.safeParse({ ...process.env, TELEGRAM_ENABLED: 'true' });
if (!config.success) {
  console.error('Invalid configuration fields:', config.error.issues.map(issue => issue.path.join('.')).join(', '));
  process.exit(1);
}
class CheckError extends Error {}
const token = config.data.TELEGRAM_BOT_TOKEN!;
async function call(method: 'getMe' | 'getWebhookInfo'): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
    const safeCode = ['ENOTFOUND', 'EAI_AGAIN', 'EPERM', 'EACCES', 'ECONNREFUSED', 'ETIMEDOUT'].includes(code) ? code : 'NETWORK_OR_TIMEOUT';
    throw new CheckError(`Telegram network request failed (${safeCode}).`);
  }
  const value = await response.json() as { ok?: boolean; result?: Record<string, unknown> };
  if (!response.ok || !value.ok || !value.result) throw new CheckError(`Telegram API verification failed (HTTP ${response.status}).`);
  return value.result;
}
try {
  const me = await call('getMe');
  if (me.is_bot !== true) throw new Error('Not a bot');
  console.log('Telegram token: valid. Owner/private-chat policy: configured.');
  // Username is bot metadata. Do not print the full account/API response.
  if (typeof me.username === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(me.username)) console.log(`Bot: @${me.username}`);
  const webhook = await call('getWebhookInfo');
  if (webhook.url) {
    console.error('Webhook exists. Polling needs webhook removal by the operator; no changes made. URL omitted.');
    process.exitCode = 1;
  } else console.log('Webhook: none. Polling can be started; keep only one Controller consumer active.');
  console.log('Read-only check: no messages sent, no getUpdates/polling started.');
} catch (error) {
  console.error(error instanceof CheckError ? error.message : 'Telegram verification failed. Raw error/URL omitted.');
  process.exitCode = 1;
}
