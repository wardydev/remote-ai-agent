import {notificationTargetsSchema} from './notification-services.js';
import{DEFAULT_LOOP_FALLBACK_MODEL}from'./loop-fallback.js';
import {isAbsolute} from 'node:path';
import { agentIdSchema, agentTokenSchema } from '@remote/protocol';
import { z } from 'zod';

export const controllerConfigSchema = z.object({
  NOTIFICATION_SERVICES: z.string().default('[]').superRefine((v,ctx)=>{try{notificationTargetsSchema.parse(JSON.parse(v));}catch{ctx.addIssue({code:'custom',message:'Expected explicit PHP notification targets'});}}),
  MINI_APP_ENABLED: z.enum(['true','false']).default('false'),
  MINI_APP_URL: z.string().url().refine(value=>new URL(value).protocol==='https:').optional(),
  MINI_APP_ORIGINS: z.string().default(''),
  MINI_APP_DATA_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  MINI_APP_DATA_DIR: z.string().refine(isAbsolute).optional(),
  MINI_APP_PREVIEW_ENABLED: z.enum(['true','false']).default('false'),
  CONTROLLER_HOST: z.string().default('127.0.0.1'),
  CONTROLLER_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  AGENT_ID: agentIdSchema,
  AGENT_CREDENTIALS: z.string().default('{}').superRefine((value,ctx)=>{try{const rows=z.record(agentIdSchema,agentTokenSchema).parse(JSON.parse(value));if(Object.keys(rows).length>16)throw new Error();}catch{ctx.addIssue({code:"custom",message:"JSON map of additional agent IDs to unique tokens required"});}}),
  AGENT_TOKEN: agentTokenSchema,
  TELEGRAM_ENABLED: z.enum(['true', 'false']).default('false'),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_OWNER_ID: z.string().optional(),
  TASKS_ENABLED: z.enum(['true','false']).default('false'),
  DASHBOARD_ENABLED: z.enum(['true','false']).default('false'),
  CODEX_AUTH_ENABLED:z.enum(['true','false']).default('false'),
  DASHBOARD_PASSWORD: z.string().max(256).optional(),
  DASHBOARD_ORIGIN: z.string().url().refine(value => { const url = new URL(value); return url.origin === value && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))); }).optional(),
  AGENT_LOOP_FALLBACK_ENABLED:z.enum(['true','false']).default('false'),
  AGENT_LOOP_FALLBACK_MODEL:z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]{1,160}$/).default(DEFAULT_LOOP_FALLBACK_MODEL),
  AGENT_LOOP_LOG_DIR:z.string().min(1).refine(isAbsolute,'Absolute log directory required').optional(),
  AGENT_LOOP_LOG_RETENTION_DAYS:z.coerce.number().int().min(1).max(30).default(7),
  AGENT_LOOP_ENABLED:z.enum(['true','false','auto']).default('auto'),
  DEEPINFRA_INTENT_ENABLED: z.enum(['true','false']).default('false'),
  DEEPINFRA_API_KEY: z.string().optional(),
  DEEPINFRA_INTENT_MODEL: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]{1,160}$/).default('Qwen/Qwen3.6-35B-A3B'),
  VOICE_ENABLED:z.enum(['true','false']).default('false'),
  VOICE_STT_MODEL:z.enum(['openai/whisper-large-v3-turbo','openai/whisper-large-v3']).default('openai/whisper-large-v3-turbo'),
  VOICE_STT_FALLBACK:z.enum(['true','false']).default('false'),
  VOICE_MAX_SECONDS:z.coerce.number().int().min(1).max(300).default(300),
  VOICE_MAX_BYTES:z.coerce.number().int().min(1024).max(20000000).default(20000000),
  VOICE_RETENTION_DAYS:z.coerce.number().int().min(1).max(365).default(30),
  VOICE_CONVERTER_EXECUTABLE:z.string().min(1).optional(),
  DEFAULT_PROJECT_ID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/).optional(),
  DISPLAY_TIMEZONE: z.string().default('Asia/Makassar').refine(value => {
    try { new Intl.DateTimeFormat('id-ID', { timeZone: value }); return true; }
    catch { return false; }
  }, 'Valid IANA timezone required'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
}).superRefine((config, ctx) => {
  try { const extra=JSON.parse(config.AGENT_CREDENTIALS) as Record<string,string>;if(config.AGENT_ID in extra||new Set([config.AGENT_TOKEN,...Object.values(extra)]).size!==1+Object.keys(extra).length)ctx.addIssue({code:'custom',path:['AGENT_CREDENTIALS'],message:'Unique agent IDs and tokens required'}); }catch{/* Field validation reports invalid JSON. */}
  if(config.MINI_APP_ENABLED==='true'&&(config.TASKS_ENABLED!=='true'||!config.MINI_APP_DATA_KEY||!config.MINI_APP_DATA_DIR||!config.TELEGRAM_BOT_TOKEN||!config.TELEGRAM_OWNER_ID))ctx.addIssue({code:'custom',path:['MINI_APP_ENABLED'],message:'Persistent tasks, Telegram owner/token and private data directory/key required'});
  if(config.AGENT_LOOP_FALLBACK_ENABLED==='true'&&(config.AGENT_LOOP_ENABLED==='false'||(config.AGENT_LOOP_ENABLED==='auto'&&config.DEEPINFRA_INTENT_ENABLED!=='true')||!config.DEEPINFRA_API_KEY||config.TASKS_ENABLED!=='true'))ctx.addIssue({code:'custom',path:['AGENT_LOOP_FALLBACK_ENABLED'],message:'Active loop, tasks and key required'});
  if(config.AGENT_LOOP_FALLBACK_ENABLED==='true'&&config.AGENT_LOOP_FALLBACK_MODEL===config.DEEPINFRA_INTENT_MODEL)ctx.addIssue({code:'custom',path:['AGENT_LOOP_FALLBACK_MODEL'],message:'Fallback must differ from primary'});
  if(config.AGENT_LOOP_ENABLED==='true'&&(!config.DEEPINFRA_API_KEY||config.TASKS_ENABLED!=='true'))ctx.addIssue({code:'custom',path:['AGENT_LOOP_ENABLED'],message:'Tasks and DeepInfra required'});
  if(config.VOICE_ENABLED==='true'&&(config.TELEGRAM_ENABLED!=='true'||config.TASKS_ENABLED!=='true'||config.DEEPINFRA_INTENT_ENABLED!=='true'||!config.DEEPINFRA_API_KEY))ctx.addIssue({code:'custom',path:['VOICE_ENABLED'],message:'Telegram, task persistence, DeepInfra key and intent required'});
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
