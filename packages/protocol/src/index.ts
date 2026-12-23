import {workspaceRequestSchema,workspaceResultSchema,workspaceProgressSchema} from './workspace.js';
export * from './workspace.js';
export * from './stream-sender.js';
import { miniCommandSchema,miniPacketSchema,miniAckSchema,miniRejectSchema,terminalRequestSchema,terminalFrameSchema } from './mini.js';
export * from './mini.js';
import{inspectionRequestSchema,inspectionResultSchema}from'./inspection.js';
export * from './inspection.js';
import { credentialRequestSchema,credentialResultSchema } from './workflows.js';
export * from './workflows.js';
import { z } from 'zod';
import { registrySnapshotSchema, scriptTaskSchema, taskEventPayloadSchema } from './tasks.js';
import { registryChangeSchema, registryChangeResultSchema, scriptTelemetrySchema } from './registry-changes.js';
import { codexAuthTransferOfferSchema,codexAuthTransferBundleSchema,codexAuthCommandSchema,codexAuthProgressSchema,codexAuthStateSchema,codexAuthChallengeSchema } from './codex-auth.js';
export * from './tasks.js';
export * from './redact.js';
export * from './registry-changes.js';
export * from './codex-auth.js';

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

export const usageErrorSchema = z.enum([
  'OFFLINE', 'UNSUPPORTED', 'TIMEOUT', 'CODEX_NOT_FOUND', 'NOT_AUTHENTICATED',
  'INVALID_RESPONSE', 'UNAVAILABLE', 'DISABLED',
]);
export type UsageError = z.infer<typeof usageErrorSchema>;
export const usageWindowSchema = z.object({
  usedPercent: z.number().finite().min(0).max(100),
  windowDurationMins: z.number().int().positive().max(5_256_000).nullable(),
  resetsAt: z.number().int().nonnegative().max(253_402_300_799).nullable(),
}).strict();
export const codexUsageSchema = z.object({
  fetchedAt: z.string().datetime(),
  plan: z.enum(['free', 'plus', 'pro', 'team', 'business', 'enterprise', 'edu', 'unknown']),
  buckets: z.array(z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    primary: usageWindowSchema.nullable(),
    secondary: usageWindowSchema.nullable(),
  }).strict()).min(1).max(8),
}).strict();
export type CodexUsage = z.infer<typeof codexUsageSchema>;
export const usageResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), usage: codexUsageSchema }).strict(),
  z.object({ ok: z.literal(false), code: usageErrorSchema }).strict(),
]);
export type UsageResult = z.infer<typeof usageResultSchema>;

const envelope = {
  version: z.literal(1),
  messageId: z.string().uuid(),
  agentId: agentIdSchema,
  timestamp: z.string().datetime(),
};
export const agentEventSchema = z.discriminatedUnion('type', [z.object({...envelope,type:z.literal('workspace.progress'),payload:workspaceProgressSchema}).strict(),z.object({...envelope,type:z.literal('workspace.result'),payload:workspaceResultSchema}).strict(),z.object({...envelope,type:z.literal('mini.terminal.frame'),payload:terminalFrameSchema}).strict(),z.object({...envelope,type:z.literal('mini.packet'),payload:miniPacketSchema}).strict(),z.object({...envelope,type:z.literal('inspection.result'),payload:inspectionResultSchema}).strict(),
  z.object({...envelope,type:z.literal('credential.result'),payload:credentialResultSchema}).strict(),
  z.object({ ...envelope, type: z.literal('agent.register'), payload: z.object({
    agentVersion: z.literal('0.1.0'), metrics: metricsSchema,
    capabilities: z.array(z.enum(['system.status', 'codex.usage', 'script.control','registry.write','script.telemetry','codex.auth','codex.auth.transfer','code.workflow','service.testing','script.oneshot','project.inspect','mini.remote','mini.sessions','mini.delivery-recovery','mini.direct-terminal','mini.session-delete','mini.terminal','workspace.manage'])).min(1).max(20),
  }).strict() }).strict(),
  z.object({ ...envelope, type: z.literal('agent.heartbeat'), payload: z.object({ metrics: metricsSchema }).strict() }).strict(),
  z.object({ ...envelope, type: z.literal('codex.usage.result'), payload: z.object({
    requestId: z.string().uuid(), result: usageResultSchema,
  }).strict() }).strict(),
  z.object({ ...envelope, type: z.literal('script.registry'), payload: registrySnapshotSchema }).strict(),
  z.object({ ...envelope, type: z.literal('task.event'), payload: taskEventPayloadSchema }).strict(),
  z.object({ ...envelope,type: z.literal('registry.result'),payload: registryChangeResultSchema }).strict(),
  z.object({ ...envelope,type: z.literal('script.telemetry'),payload: scriptTelemetrySchema }).strict(),
  z.object({...envelope,type:z.literal('codex.auth.transfer.offer'),payload:codexAuthTransferOfferSchema}).strict(),
  z.object({...envelope,type:z.literal('codex.auth.transfer.bundle'),payload:codexAuthTransferBundleSchema}).strict(),
  z.object({ ...envelope,type:z.literal('codex.auth.progress'),payload:codexAuthProgressSchema }).strict(),
  z.object({ ...envelope,type:z.literal('codex.auth.challenge'),payload:codexAuthChallengeSchema }).strict(),
  z.object({ ...envelope,type:z.literal('codex.auth.snapshot'),payload:z.object({state:codexAuthStateSchema,activeOperationId:z.string().uuid().optional(),notFound:z.array(z.string().uuid()).max(10)}).strict() }).strict(),
]);
export type AgentEvent = z.infer<typeof agentEventSchema>;
export const controllerEventSchema = z.discriminatedUnion('type', [z.object({...envelope,type:z.literal('workspace.request'),payload:workspaceRequestSchema}).strict(),z.object({...envelope,type:z.literal('mini.terminal.request'),payload:terminalRequestSchema}).strict(),z.object({...envelope,type:z.literal('mini.command'),payload:miniCommandSchema}).strict(),z.object({...envelope,type:z.literal('mini.ack'),payload:miniAckSchema}).strict(),z.object({...envelope,type:z.literal('mini.reject'),payload:miniRejectSchema}).strict(),z.object({...envelope,type:z.literal('inspection.request'),payload:inspectionRequestSchema}).strict(),z.object({...envelope,type:z.literal('credential.request'),payload:credentialRequestSchema}).strict(),z.object({
  ...envelope,
  type: z.literal('agent.registered'),
  payload: z.object({ heartbeatMs: z.literal(15_000) }).strict(),
}).strict(), z.object({
  ...envelope, type: z.literal('codex.usage.request'), expiresAt: z.string().datetime(),
  payload: z.object({ requestId: z.string().uuid() }).strict(),
}).strict(),
z.object({ ...envelope, type: z.literal('task.execute'), payload: scriptTaskSchema }).strict(),
z.object({ ...envelope, type: z.literal('event.ack'), payload: z.object({ eventId: z.string().uuid() }).strict() }).strict(),
z.object({ ...envelope, type: z.literal('task.reconcile'), payload: z.object({ taskIds: z.array(z.string().uuid()).max(50) }).strict() }).strict(),
z.object({ ...envelope, type: z.literal('task.cancel'), payload: z.object({ taskId: z.string().uuid(),actorId: z.string().regex(/^[1-9]\d{0,19}$/) }).strict() }).strict(),
z.object({ ...envelope,type: z.literal('registry.change'),payload: registryChangeSchema }).strict(),
z.object({...envelope,type:z.literal('codex.auth.transfer.release'),payload:z.object({operationId:z.string().uuid()}).strict()}).strict(),
z.object({...envelope,type:z.literal('codex.auth.transfer.deliver'),payload:codexAuthTransferBundleSchema}).strict(),
z.object({ ...envelope,type:z.literal('codex.auth.command'),payload:codexAuthCommandSchema }).strict(),
z.object({ ...envelope,type:z.literal('codex.auth.sync'),payload:z.object({actorId:z.string().regex(/^[1-9]\d{0,19}$/),operationIds:z.array(z.string().uuid()).max(10)}).strict() }).strict(),
z.object({ ...envelope,type:z.literal('codex.auth.cancel'),payload:z.object({actorId:z.string().regex(/^[1-9]\d{0,19}$/),operationId:z.string().uuid()}).strict() }).strict(),
z.object({ ...envelope,type:z.literal('codex.auth.ack'),payload:z.object({operationId:z.string().uuid(),sequence:z.number().int().positive()}).strict() }).strict(),
]);

export function isOwnerPrivateChat(ownerId: number, userId: number | undefined, chatType: string | undefined): boolean {
  return Number.isSafeInteger(ownerId) && ownerId > 0 && userId === ownerId && chatType === 'private';
}
