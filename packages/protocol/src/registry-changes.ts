import { z } from 'zod';
import { resourceId, taskResultSchema } from './tasks.js';
export const scriptDefinitionSchema = z.object({
  id: resourceId.refine(value => !['project','bot-login'].includes(value),'Reserved built-in target ID'),name: z.string().trim().min(2).max(80),
  aliases: z.array(z.string().trim().min(2).max(40).regex(/^[\p{L}\p{N} _-]+$/u)).max(4).default([]),
  runtime: z.enum(['php','node']),entrypoint: z.string().min(1).max(180).refine(value => !/^[\\/]|^[A-Za-z]:|[\x00-\x1f]/.test(value)
    && !value.split(/[\\/]/).some(part => !part || ['..','.','.git','.env','node_modules','uploads','.codex','.agents'].includes(part)),'Use a relative source file within the registered project'),
  dependsOn: z.array(resourceId).max(16).default([]),quietAfterSeconds: z.number().int().min(120).max(86400).default(900),enabled: z.boolean().default(true),
}).strict().superRefine((value,ctx) => {
  if (!(value.runtime === 'php' ? /\.php$/i : /\.(?:js|cjs|mjs)$/i).test(value.entrypoint)) ctx.addIssue({ code: 'custom',path: ['entrypoint'],message: 'Runtime and source extension must match' });
});
export type ScriptDefinition = z.infer<typeof scriptDefinitionSchema>;
export const registryChangeSchema = z.object({ id: z.string().uuid(),actorId: z.string().regex(/^[1-9]\d{0,19}$/),
  baseRevision: z.string().regex(/^[a-f0-9]{64}$/),projectId: resourceId,definition: scriptDefinitionSchema,
}).strict();
export type RegistryChange = z.infer<typeof registryChangeSchema>;
export const registryChangeResultSchema = z.object({ id: z.string().uuid(),status: z.enum(['applied','rejected']),
  code: z.enum(['APPLIED','REVISION_CHANGED','BUSY','PROCESS_NOT_STOPPED','DEPENDENCY_CONFLICT','INVALID_SCRIPT','WRITE_FAILED','DISABLED']),
  configRevision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type RegistryChangeResult = z.infer<typeof registryChangeResultSchema>;
export const scriptTelemetrySchema = z.object({ configRevision: z.string().regex(/^[a-f0-9]{64}$/),observedAt: z.string().datetime(),
  scripts: z.array(z.object({ projectId: resourceId,scriptId: resourceId,result: taskResultSchema }).strict()).max(128),
}).strict();
export type ScriptTelemetry = z.infer<typeof scriptTelemetrySchema>;
