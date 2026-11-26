import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { controllerConfigSchema } from './config.js';
import { createController } from './server.js';
import { createTelegramBot, telegramCommands } from './telegram.js';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../../../.env', import.meta.url)) });
const parsed = controllerConfigSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid configuration fields:', parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  process.exit(1);
}
const config = parsed.data;
const { app, registry, usage } = createController(config);
const bot = config.TELEGRAM_ENABLED === 'true'
  ? createTelegramBot(config.TELEGRAM_BOT_TOKEN!, Number(config.TELEGRAM_OWNER_ID), registry, usage,
    { defaultAgentId: config.AGENT_ID, timezone: config.DISPLAY_TIMEZONE }) : undefined;
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  if (bot?.isRunning()) await bot.stop();
  await app.close();
}
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
try {
  await app.listen({ host: config.CONTROLLER_HOST, port: config.CONTROLLER_PORT });
  if (bot) {
    void bot.start({ allowed_updates: ['message'], onStart: async () => {
      app.log.info('Telegram polling active');
      try { await bot.api.setMyCommands(telegramCommands, { scope: { type: 'all_private_chats' } }); }
      catch { app.log.warn('Telegram command menu could not be updated; commands remain available'); }
    } })
      .catch(async () => {
        app.log.error('Telegram polling stopped; verify connectivity and credentials');
        process.exitCode = 1;
        await stop();
      });
  }
} catch {
  app.log.error('Controller failed to start; verify port and configuration');
  process.exitCode = 1;
  await stop();
}
