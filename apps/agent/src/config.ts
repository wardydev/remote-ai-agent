import { agentIdSchema, agentTokenSchema, controllerUrlSchema } from '@remote/protocol';
import { z } from 'zod';

export const agentConfigSchema = z.object({
  AGENT_ID: agentIdSchema,
  AGENT_TOKEN: agentTokenSchema,
  CONTROLLER_URL: controllerUrlSchema,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});
export type AgentConfig = z.infer<typeof agentConfigSchema>;
