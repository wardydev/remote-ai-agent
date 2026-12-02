import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { proposalSchema,scriptRequestSchema,scriptProposalSchema,scriptRunResultSchema } from './workflows.js';
import { z } from 'zod';

export const resourceId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
export const taskStatusSchema = z.enum(['awaiting_approval', 'queued', 'dispatched', 'accepted', 'running', 'completed', 'failed', 'cancelled', 'expired', 'unknown']);
export type TaskStatus = z.infer<typeof taskStatusSchema>;
export const terminalStatuses: TaskStatus[] = ['completed', 'failed', 'cancelled', 'expired'];
export const taskActionSchema = z.enum(['start', 'stop', 'restart', 'status', 'logs', 'analyze', 'plan', 'code', 'verify', 'service-test', 'discard', 'apply', 'rollback', 'script-plan', 'script-run']);
export const taskPayloadSchema = z.object({
  action: taskActionSchema, projectId: resourceId, scriptId: resourceId,
  configRevision: z.string().regex(/^[a-f0-9]{64}$/), lines: z.number().int().min(1).max(100).default(50),
  plan: z.array(resourceId).min(1).max(16).optional(),
  confirmationRequired:z.literal(true).optional(),
  conversationContext:z.string().max(6000).optional(),
  prompt: z.string().min(1).max(2000).optional(),
  scriptRequest:scriptRequestSchema.optional(), scriptProposal:scriptProposalSchema.optional(),
  approvedPlan:proposalSchema.optional(), testDescription:z.string().max(3600).optional(),
  proposalId: z.string().uuid().optional(), proposalHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  testId: resourceId.optional(), credentialId: resourceId.optional(), credentialVersion:z.string().uuid().optional(),
  inputSource: z.literal('voice').optional(),
  voiceMessageId: z.string().uuid().optional(),
}).strict().refine(value => !!value.voiceMessageId === (value.inputSource === 'voice'), 'Voice source and message ID must be paired').refine(value => !['code','verify','discard','apply','rollback'].includes(value.action) || !!(value.proposalId && value.proposalHash && value.approvedPlan && value.approvedPlan.id===value.proposalId && value.approvedPlan.hash===value.proposalHash), 'Approved proposal reference required').refine(value => value.action!=='service-test' || !!value.testId, 'Registered test required').refine(value=>value.action!=='script-plan'||!!value.scriptRequest,'Script request required').refine(value=>value.action!=='script-run'||!!value.scriptProposal?.ready,'Execution proposal required').refine(value => !!value.credentialId===!!value.credentialVersion, 'Credential version required');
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
  code: z.enum(['STARTED', 'ALREADY_RUNNING', 'STOPPED', 'NOT_RUNNING', 'EXITED', 'SCRIPT_FAILED', 'POLICY_DENIED', 'CONFIG_CHANGED', 'EXPIRED', 'PROCESS_UNKNOWN', 'EXECUTION_FAILED', 'LOGS', 'STATUS', 'BUSY', 'START_UNCERTAIN',
    'PORT_IN_USE','API_NOT_READY','DEPENDENCY_NOT_READY','TAKEOVER_REQUIRED','ANALYSIS_PROGRESS','ANALYSIS_COMPLETED','ANALYSIS_FAILED','ANALYSIS_TIMEOUT','ANALYSIS_INTERRUPTED','ANALYSIS_CANCELLED','CANCEL_REQUESTED','PLAN_READY','CODE_READY','VERIFY_COMPLETED','SERVICE_TEST_COMPLETED','WORKFLOW_FAILED','WORKTREE_DISCARDED','SCRIPT_INFO','SCRIPT_PLAN_READY','SCRIPT_RUN_COMPLETED','SCRIPT_RUN_FAILED','SCRIPT_RUN_CANCELLED','SCRIPT_RUN_PROGRESS','CHANGE_APPLIED','CHANGE_ROLLED_BACK']),
  scriptProposal:scriptProposalSchema.optional(),scriptRuns:z.array(scriptRunResultSchema).max(20).optional(),
  testPassed:z.boolean().optional(), proposal: proposalSchema.optional(), artifactId:z.string().uuid().optional(),
  text: z.string().max(4096).optional(), pid: z.number().int().positive().optional(),
  exitCode: z.number().int().nullable().optional(), processStatus: z.enum(['running', 'stopped', 'unknown']).optional(),
}).strict();
export type TaskResult = z.infer<typeof taskResultSchema>;
export const executionStatusSchema = z.enum(['accepted', 'running', 'completed', 'failed', 'unknown', 'cancelled']);
export const taskEventPayloadSchema = z.object({
  taskId: z.string().uuid(), eventId: z.string().uuid(), sequence: z.number().int().positive(),
  status: executionStatusSchema, result: taskResultSchema.optional(),
  observedAt: z.string().datetime().optional(),
}).strict();
export type TaskEventPayload = z.infer<typeof taskEventPayloadSchema>;
export const registrySnapshotSchema = z.object({
  configRevision: z.string().regex(/^[a-f0-9]{64}$/),
  projects: z.array(z.object({ id: resourceId, name: z.string().min(1).max(80),
    verifyCommand:z.string().max(3400).optional(), codingEnabled:z.boolean().optional(), serviceTests:z.array(z.object({id:resourceId,name:z.string().max(80),scriptId:resourceId,method:z.enum(['GET','POST']),url:z.string().url().max(1000),effect:z.string().min(1).max(300)}).strict()).max(16).optional(),
    analysisEnabled: z.boolean().optional(), takeoverConfirmed: z.boolean().optional(),
    runtimes: z.array(z.enum(['php','node'])).max(2).optional(),
    scripts: z.array(z.object({ id: resourceId, type: z.literal('long-running'),
      role: z.enum(['api','bot-login','worker']).optional(), dependsOn: z.array(resourceId).max(16).optional(),
      name: z.string().max(80).optional(),aliases: z.array(z.string().max(40)).max(4).optional(),enabled: z.boolean().optional(),
      runtime: z.enum(['php','node']).optional(),entrypoint: z.string().max(180).optional(),quietAfterSeconds: z.number().int().optional(),managedByDashboard: z.boolean().optional(),
    }).strict()).max(16),
  }).strict()).max(8),
}).strict();
export type RegistrySnapshot = z.infer<typeof registrySnapshotSchema>;
export function mutating(action: TaskPayload['action']): boolean { return ['start', 'stop', 'restart', 'code', 'verify', 'service-test', 'discard', 'script-run', 'apply', 'rollback'].includes(action); }
// Owner-approved policy: registered script control executes without confirmation.
// Keep the legacy approval helpers for existing history and signed old tasks.
export function needsApproval(action: TaskPayload['action']): boolean { return ['code','verify','service-test','discard','script-run','apply','rollback'].includes(action); }
export function payloadHash(payload: TaskPayload): string {
  const values: unknown[] = [payload.action, payload.projectId, payload.scriptId, payload.configRevision, payload.lines];
  if (payload.plan || payload.prompt) values.push(payload.plan ?? null,payload.prompt ?? null);
  if (payload.inputSource || payload.voiceMessageId) values.push(payload.inputSource ?? null,payload.voiceMessageId ?? null);
  if (payload.proposalId || payload.testId || payload.credentialId) values.push(payload.proposalId??null,payload.proposalHash??null,payload.testId??null,payload.credentialId??null,payload.credentialVersion??null,payload.approvedPlan??null,payload.testDescription??null);
  if(payload.confirmationRequired)values.push(true);
  if(payload.conversationContext)values.push(payload.conversationContext);
  if(payload.scriptRequest||payload.scriptProposal)values.push(payload.scriptRequest??null,payload.scriptProposal??null);
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
export function stopPlan(registry: RegistrySnapshot, projectId: string, scriptId: string): string[] {
  const project = registry.projects.find(value => value.id === projectId);
  if (!project?.scripts.some(script => script.id === scriptId)) throw new Error('Unknown target');
  const result: string[] = []; const visited = new Set<string>(); const visiting = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) throw new Error('Dependency cycle');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const candidate of project!.scripts) if (candidate.dependsOn?.includes(id)) visit(candidate.id);
    visiting.delete(id); visited.add(id); result.push(id);
  }
  visit(scriptId); return result;
}
export function approvalSignature(task: ScriptTask, secret: string): string {
  return createHmac('sha256', secret).update(JSON.stringify(['approval:v1', task.id, task.actorId, task.expiresAt,
    payloadHash(task.payload), task.approval?.id, task.approval?.expiresAt])).digest('hex');
}
export function validApproval(task: ScriptTask, secret: string, now = Date.now()): boolean {
  if (!task.approval) return !needsApproval(task.payload.action)&&!task.payload.confirmationRequired;
  if (!task.approval || Date.parse(task.approval.expiresAt) <= now || Date.parse(task.expiresAt) <= now
    || Date.parse(task.approval.expiresAt) > Date.parse(task.expiresAt)) return false;
  return timingSafeEqual(Buffer.from(task.approval.signature, 'hex'), Buffer.from(approvalSignature(task, secret), 'hex'));
}
export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  if (terminalStatuses.includes(from)) return false;
  if (to === 'unknown') return ['dispatched', 'accepted', 'running', 'unknown'].includes(from);
  if (from === 'unknown') return ['running', 'completed', 'failed', 'cancelled'].includes(to);
  if (from === to && ['accepted','running'].includes(from)) return true;
  const transitions: Partial<Record<TaskStatus, TaskStatus[]>> = {
    awaiting_approval: ['queued', 'cancelled', 'expired'], queued: ['dispatched', 'expired', 'failed'],
    dispatched: ['accepted', 'running', 'completed', 'failed', 'cancelled'], accepted: ['running', 'completed', 'failed', 'cancelled'],
    running: ['completed', 'failed', 'cancelled'],
  };
  return transitions[from]?.includes(to) ?? false;
}
