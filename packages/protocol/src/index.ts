import { z } from 'zod';

export const HEARTBEAT_MS = 15_000;
export const OFFLINE_MS = 45_000;
export const MAX_PAYLOAD_BYTES = 16_384;
export const agentIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
export const agentTokenSchema = z.string().min(32).max(256).regex(/^[A-Za-z0-9_-]+$/).refine(
  value => !/replace-with|change-me|copy-the-random/i.test(value), 'Generate a real agent token',
);
export const controllerUrlSchema = z.string().url().refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash && url.pathname === '/agent'
    && (url.protocol === 'wss:' || (url.protocol === 'ws:'
      && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)));
}, 'Use wss://host/agent; ws:// is restricted to loopback');

export const metricsSchema = z.object({
  hostname: z.string().min(1).max(255),
  platform: z.string().max(32),
  release: z.string().max(128),
  uptimeSeconds: z.number().nonnegative().finite(),
  totalMemoryBytes: z.number().nonnegative().finite(),
  freeMemoryBytes: z.number().nonnegative().finite(),
}).strict();
export type SystemMetrics = z.infer<typeof metricsSchema>;

const envelope = {
  version: z.literal(1),
  messageId: z.string().uuid(),
  agentId: agentIdSchema,
  timestamp: z.string().datetime(),
};
export const agentEventSchema = z.discriminatedUnion('type', [
  z.object({ ...envelope, type: z.literal('agent.register'), payload: z.object({
    agentVersion: z.literal('0.1.0'), metrics: metricsSchema,
    capabilities: z.tuple([z.literal('system.status')]),
  }).strict() }).strict(),
  z.object({ ...envelope, type: z.literal('agent.heartbeat'), payload: z.object({ metrics: metricsSchema }).strict() }).strict(),
]);
export type AgentEvent = z.infer<typeof agentEventSchema>;
export const controllerEventSchema = z.object({
  ...envelope,
  type: z.literal('agent.registered'),
  payload: z.object({ heartbeatMs: z.literal(15_000) }).strict(),
}).strict();

export function isOwnerPrivateChat(ownerId: number, userId: number | undefined, chatType: string | undefined): boolean {
  return Number.isSafeInteger(ownerId) && ownerId > 0 && userId === ownerId && chatType === 'private';
}
