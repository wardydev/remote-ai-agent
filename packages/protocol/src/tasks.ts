import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const resourceId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
export const taskStatusSchema = z.enum(['awaiting_approval', 'queued', 'dispatched', 'accepted', 'running', 'completed', 'failed', 'cancelled', 'expired', 'unknown']);
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export const terminalStatuses: TaskStatus[] = ['completed', 'failed', 'cancelled', 'expired'];
export const taskActionSchema = z.enum(['start', 'stop', 'restart', 'status', 'logs']);
export const taskPayloadSchema = z.object({
  action: taskActionSchema, projectId: resourceId, scriptId: resourceId,
  configRevision: z.string().regex(/^[a-f0-9]{64}$/), lines: z.number().int().min(1).max(100).default(50),
}).strict();
export type TaskPayload = z.infer<typeof taskPayloadSchema>;
export const approvalProofSchema = z.object({
  id: z.string().uuid(), expiresAt: z.string().datetime(), signature: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const scriptTaskSchema = z.object({
  id: z.string().uuid(), actorId: z.string().regex(/^[1-9]\d{0,19}$/),
  expiresAt: z.string().datetime(), payload: taskPayloadSchema, approval: approvalProofSchema.optional(),
}).strict();
export type ScriptTask = z.infer<typeof scriptTaskSchema>;
export const taskResultSchema = z.object({
  code: z.enum(['STARTED', 'ALREADY_RUNNING', 'STOPPED', 'NOT_RUNNING', 'EXITED', 'SCRIPT_FAILED', 'POLICY_DENIED', 'CONFIG_CHANGED', 'EXPIRED', 'PROCESS_UNKNOWN', 'EXECUTION_FAILED', 'LOGS', 'STATUS', 'BUSY', 'START_UNCERTAIN']),
  text: z.string().max(4096).optional(), pid: z.number().int().positive().optional(),
  exitCode: z.number().int().nullable().optional(), processStatus: z.enum(['running', 'stopped', 'unknown']).optional(),
}).strict();
export type TaskResult = z.infer<typeof taskResultSchema>;
export const executionStatusSchema = z.enum(['accepted', 'running', 'completed', 'failed', 'unknown']);
export const taskEventPayloadSchema = z.object({
  taskId: z.string().uuid(), eventId: z.string().uuid(), sequence: z.number().int().positive(),
  status: executionStatusSchema, result: taskResultSchema.optional(),
  observedAt: z.string().datetime().optional(),
}).strict();
export type TaskEventPayload = z.infer<typeof taskEventPayloadSchema>;
export const registrySnapshotSchema = z.object({
  configRevision: z.string().regex(/^[a-f0-9]{64}$/),
  projects: z.array(z.object({ id: resourceId, name: z.string().min(1).max(80),
    scripts: z.array(z.object({ id: resourceId, type: z.literal('long-running') }).strict()).max(16),
  }).strict()).max(8),
}).strict();
export type RegistrySnapshot = z.infer<typeof registrySnapshotSchema>;
export function mutating(action: TaskPayload['action']): boolean { return ['start', 'stop', 'restart'].includes(action); }
export function needsApproval(action: TaskPayload['action']): boolean { return action === 'stop' || action === 'restart'; }
export function payloadHash(payload: TaskPayload): string {
  return createHash('sha256').update(JSON.stringify([payload.action, payload.projectId, payload.scriptId, payload.configRevision, payload.lines])).digest('hex');
}
export function approvalSignature(task: ScriptTask, secret: string): string {
  return createHmac('sha256', secret).update(JSON.stringify(['approval:v1', task.id, task.actorId, task.expiresAt,
    payloadHash(task.payload), task.approval?.id, task.approval?.expiresAt])).digest('hex');
}
export function validApproval(task: ScriptTask, secret: string, now = Date.now()): boolean {
  if (!needsApproval(task.payload.action)) return true;
  if (!task.approval || Date.parse(task.approval.expiresAt) <= now || Date.parse(task.expiresAt) <= now
    || Date.parse(task.approval.expiresAt) > Date.parse(task.expiresAt)) return false;
  return timingSafeEqual(Buffer.from(task.approval.signature, 'hex'), Buffer.from(approvalSignature(task, secret), 'hex'));
}
export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  if (terminalStatuses.includes(from)) return false;
  if (to === 'unknown') return ['dispatched', 'accepted', 'running', 'unknown'].includes(from);
  if (from === 'unknown') return ['running', 'completed', 'failed'].includes(to);
  const transitions: Partial<Record<TaskStatus, TaskStatus[]>> = {
    awaiting_approval: ['queued', 'cancelled', 'expired'], queued: ['dispatched', 'expired', 'failed'],
    dispatched: ['accepted', 'running', 'completed', 'failed'], accepted: ['running', 'completed', 'failed'],
    running: ['completed', 'failed'],
  };
  return transitions[from]?.includes(to) ?? false;
}
