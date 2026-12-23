import { agentIdSchema, agentTokenSchema, controllerUrlSchema } from '@remote/protocol';
import { z } from 'zod';
import path from 'node:path';
import { codexExecutionConfigSchema } from './codex-execution.js';

export const agentConfigSchema = z.object({
  ...codexExecutionConfigSchema.shape,
  REMOTE_MAX_LIVE_SESSIONS:z.coerce.number().int().min(1).max(4).default(4),
  BACKEND_MCP_ENABLED:z.enum(['true','false','auto']).default('auto'),
  WORKSPACE_MANAGEMENT_ENABLED:z.enum(['true','false']).default('false'),
  WORKSPACE_ROOT:z.string().refine(path.isAbsolute).optional(),
  WORKSPACE_ALLOWED_ROOTS:z.string().default('[]').refine(v=>{try{const a=JSON.parse(v);return Array.isArray(a)&&a.length<=16&&a.every(x=>typeof x==='string'&&path.isAbsolute(x));}catch{return false;}},'JSON array of absolute registration roots required'),
  CLOUDPANEL_ENABLED:z.enum(['true','false']).default('false'),
  CLOUDPANEL_EXECUTABLE:z.string().refine(path.isAbsolute).default('/usr/bin/clpctl'),
  REMOTE_CODEX_ENABLED: z.enum(['true','false']).default('false'),
  REMOTE_TERMINAL_SHELL:z.string().refine(path.isAbsolute).optional(),
  REMOTE_TERMINAL_ENABLED: z.enum(['true','false']).default('false'),
  AGENT_ID: agentIdSchema,
  AGENT_TOKEN: agentTokenSchema,
  CONTROLLER_URL: controllerUrlSchema,
  ONE_SHOT_ENABLED:z.enum(['true','false','auto']).default('auto'),
  CODING_ENABLED:z.enum(['true','false','auto']).default('auto'),
  SERVICE_TESTING_ENABLED:z.enum(['true','false','auto']).default('auto'),
  CODEX_USAGE_ENABLED: z.enum(['true', 'false']).default('true'),
  CODEX_AUTH_ENABLED:z.enum(['true','false']).default('false'),
  CODEX_EXECUTABLE: z.string().min(1).optional(),
  CODEX_USAGE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(15_000).default(12_000),
  SCRIPT_CONTROL_ENABLED: z.enum(['true','false']).default('false'),
  REGISTRY_MANAGEMENT_ENABLED: z.enum(['true','false']).default('false'),
  AGENT_DATA_DIR: z.string().min(1).optional(),
  SCRIPT_REGISTRY_FILE: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
}).superRefine((value, ctx) => {
  if(value.BACKEND_MCP_ENABLED==='true'&&value.WORKSPACE_MANAGEMENT_ENABLED!=='true')ctx.addIssue({code:'custom',path:['BACKEND_MCP_ENABLED'],message:'Workspace management required'});
  if(value.WORKSPACE_MANAGEMENT_ENABLED==='true'&&(!value.WORKSPACE_ROOT||value.REMOTE_CODEX_ENABLED!=='true'))ctx.addIssue({code:'custom',path:['WORKSPACE_MANAGEMENT_ENABLED'],message:'Private workspace root and remote Codex required'});
  if(value.CLOUDPANEL_ENABLED==='true'&&value.WORKSPACE_MANAGEMENT_ENABLED!=='true')ctx.addIssue({code:'custom',path:['CLOUDPANEL_ENABLED'],message:'Workspace management required'});
  if(value.REMOTE_CODEX_ENABLED==='true'&&(value.CODEX_AUTH_ENABLED!=='true'||value.SCRIPT_CONTROL_ENABLED!=='true'))ctx.addIssue({code:'custom',path:['REMOTE_CODEX_ENABLED'],message:'Persistent runtime and coordinated Codex login required'});
  if((value.ONE_SHOT_ENABLED==='true'||value.CODING_ENABLED==='true'||value.SERVICE_TESTING_ENABLED==='true')&&value.SCRIPT_CONTROL_ENABLED!=='true')ctx.addIssue({code:'custom',path:['SCRIPT_CONTROL_ENABLED'],message:'Workflow requires persistent script runtime'});
  if(value.CODING_ENABLED==='true'&&value.CODEX_AUTH_ENABLED!=='true')ctx.addIssue({code:'custom',path:['CODING_ENABLED'],message:'Coding requires coordinated Codex authentication'});
  if (value.CODEX_ANALYSIS_WORKSPACE_DIR && !path.isAbsolute(value.CODEX_ANALYSIS_WORKSPACE_DIR)) ctx.addIssue({code:'custom',path:['CODEX_ANALYSIS_WORKSPACE_DIR'],message:'Absolute workspace directory required'});
  if(value.CODEX_AUTH_ENABLED==='true'&&value.SCRIPT_CONTROL_ENABLED!=='true')ctx.addIssue({code:'custom',path:['CODEX_AUTH_ENABLED'],message:'Script runtime and persistent Agent data are required'});
  if (value.SCRIPT_CONTROL_ENABLED === 'true') for (const key of ['AGENT_DATA_DIR','SCRIPT_REGISTRY_FILE'] as const) {
    if (!value[key] || !path.isAbsolute(value[key])) ctx.addIssue({ code: 'custom', path: [key], message: 'Explicit absolute persistent data path and registry required' });
  }
});
export type AgentConfig = z.infer<typeof agentConfigSchema>;
