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
  DISPLAY_TIMEZONE: z.string().default('Asia/Makassar').refine(value => {
    try { new Intl.DateTimeFormat('id-ID', { timeZone: value }); return true; }
    catch { return false; }
  }, 'Valid IANA timezone required'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
}).superRefine((config, ctx) => {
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
