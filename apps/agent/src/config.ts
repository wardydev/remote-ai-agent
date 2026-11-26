import { agentIdSchema, agentTokenSchema, controllerUrlSchema } from '@remote/protocol';
import { z } from 'zod';

export const agentConfigSchema = z.object({
  AGENT_ID: agentIdSchema,
  AGENT_TOKEN: agentTokenSchema,
  CONTROLLER_URL: controllerUrlSchema,
  CODEX_USAGE_ENABLED: z.enum(['true', 'false']).default('true'),
  CODEX_EXECUTABLE: z.string().min(1).optional(),
  CODEX_USAGE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(15_000).default(12_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});
export type AgentConfig = z.infer<typeof agentConfigSchema>;
