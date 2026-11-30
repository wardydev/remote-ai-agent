import { agentIdSchema, agentTokenSchema } from '@remote/protocol';
import { z } from 'zod';

export const controllerConfigSchema = z.object({
  CONTROLLER_HOST: z.string().default('127.0.0.1'),
  CONTROLLER_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  AGENT_ID: agentIdSchema,
  AGENT_TOKEN: agentTokenSchema,
  TELEGRAM_ENABLED: z.enum(['true', 'false']).default('false'),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_OWNER_ID: z.string().optional(),
  TASKS_ENABLED: z.enum(['true','false']).default('false'),
  DASHBOARD_ENABLED: z.enum(['true','false']).default('false'),
  CODEX_AUTH_ENABLED:z.enum(['true','false']).default('false'),
  DASHBOARD_PASSWORD: z.string().max(256).optional(),
  DASHBOARD_ORIGIN: z.string().url().refine(value => { const url = new URL(value); return url.origin === value && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))); }).optional(),
  DEEPINFRA_INTENT_ENABLED: z.enum(['true','false']).default('false'),
  DEEPINFRA_API_KEY: z.string().optional(),
  DEEPINFRA_INTENT_MODEL: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]{1,160}$/).default('Qwen/Qwen3.6-35B-A3B'),
  DEFAULT_PROJECT_ID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/).optional(),
  DISPLAY_TIMEZONE: z.string().default('Asia/Makassar').refine(value => {
    try { new Intl.DateTimeFormat('id-ID', { timeZone: value }); return true; }
    catch { return false; }
  }, 'Valid IANA timezone required'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
}).superRefine((config, ctx) => {
  if(config.CODEX_AUTH_ENABLED==='true'&&(config.DASHBOARD_ENABLED!=='true'||config.TASKS_ENABLED!=='true'))ctx.addIssue({code:'custom',path:['CODEX_AUTH_ENABLED'],message:'Dashboard and task persistence required'});
  if (config.DASHBOARD_ENABLED === 'true' && (config.TASKS_ENABLED !== 'true' || !config.DASHBOARD_PASSWORD || config.DASHBOARD_PASSWORD.length < 16)) ctx.addIssue({ code: 'custom',path: ['DASHBOARD_ENABLED'],message: 'Tasks and a dashboard password of at least 16 characters required' });
  if (config.DEEPINFRA_INTENT_ENABLED === 'true' && (!config.DEEPINFRA_API_KEY || config.TASKS_ENABLED !== 'true')) ctx.addIssue({ code: 'custom',path: ['DEEPINFRA_INTENT_ENABLED'],message: 'Task persistence and API key required' });
  if (config.TELEGRAM_ENABLED === 'true') {
    if (!config.TELEGRAM_BOT_TOKEN || !/^\d+:[\w-]+$/.test(config.TELEGRAM_BOT_TOKEN)) {
      ctx.addIssue({ code: 'custom', path: ['TELEGRAM_BOT_TOKEN'], message: 'Valid bot token required' });
    }
  }
  if (config.TELEGRAM_ENABLED === 'true' || config.TASKS_ENABLED === 'true') {
    const owner = Number(config.TELEGRAM_OWNER_ID);
    if (!/^[1-9]\d*$/.test(config.TELEGRAM_OWNER_ID ?? '') || !Number.isSafeInteger(owner) || owner <= 0) {
      ctx.addIssue({ code: 'custom', path: ['TELEGRAM_OWNER_ID'], message: 'Numeric owner ID required' });
    }
  }
});
export type ControllerConfig = z.infer<typeof controllerConfigSchema>;
