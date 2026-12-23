import {installNotificationRoutes,type NotificationServices} from './notification-services.js';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { credentialRequestSchema } from '@remote/protocol';
import type { CredentialService } from './credentials.js';
import { registryChangeSchema, taskActionSchema, resourceId } from '@remote/protocol';
import { z } from 'zod';
import type { ControllerConfig } from './config.js';
import type { TaskService } from './tasks.js';
import type { AgentRegistry } from './agents.js';
import type { RegistryManagement, TelemetryCache } from './registry-management.js';
import type { UsageService } from './usage.js';
import type {CodexAuthGroups} from './codex-auth-groups.js';
import type { CodexAuthService } from './codex-auth-service.js';

export function installDashboard(app: FastifyInstance,config: ControllerConfig,services: {
  notifications?:NotificationServices; tasks: TaskService; registry: AgentRegistry; registryManagement: RegistryManagement; telemetry: TelemetryCache; usage: UsageService;codexAuth?:CodexAuthService;authGroups?:CodexAuthGroups;authServices?:Map<string,CodexAuthService>;credentials?:CredentialService;
}) {
  const salt = randomBytes(16); const password = scryptSync(config.DASHBOARD_PASSWORD!,salt,32);
  const sessions = new Map<string,number>(); const attempts = new Map<string,{ count: number; until: number }>();
  const actor = config.TELEGRAM_OWNER_ID!;
  const cookieName = 'raa_dashboard';
  function session(request: FastifyRequest): string | undefined {
    const id = new RegExp(`(?:^|;\\s*)${cookieName}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(request.headers.cookie ?? '')?.[1];
    if (id && (sessions.get(id) ?? 0) > Date.now()) return id;
    if (id) sessions.delete(id); return undefined;
  }
  function origin(request: FastifyRequest): string | undefined {
    if (config.DASHBOARD_ORIGIN) return config.DASHBOARD_ORIGIN;
    try { const url = new URL('http://'+request.headers.host); return ['localhost','127.0.0.1','[::1]'].includes(url.hostname) && Number(url.port || 80) === config.CONTROLLER_PORT ? url.origin : undefined; } catch { return undefined; }
  }
  function cookie(request: FastifyRequest,id: string,age: number): string {
    return `${cookieName}=${id}; Path=/dashboard; HttpOnly; SameSite=Strict; Max-Age=${age}${origin(request)?.startsWith('https:') ? '; Secure' : ''}`;
  }
  app.addHook('onRequest',async (request,reply) => {
    if (!request.url.startsWith('/dashboard')) return;
    reply.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer')
      .header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
    if (!request.url.startsWith('/dashboard/api/')) return;
    const path = request.url.split('?')[0];
    if (request.method !== 'GET' && (request.headers.origin !== origin(request) || !origin(request))) return reply.code(403).send({ error: 'ORIGIN_DENIED' });
    if (path !== '/dashboard/api/login' && path !== '/dashboard/api/session' && !session(request)) return reply.code(401).send({ error: 'LOGIN_REQUIRED' });
  });
  for (const [url,file,type] of [['/dashboard','index.html','text/html'],['/dashboard/','index.html','text/html'],['/dashboard/app.css','app.css','text/css'],['/dashboard/app.js','app.js','text/javascript']] as const) {
    app.get(url,async (_request,reply) => reply.type(type).send(await readFile(new URL('../ui/'+file,import.meta.url),'utf8')));
  }
  app.get('/',async (_request,reply) => reply.redirect('/dashboard'));
  app.get('/dashboard/api/session',async request => ({ authenticated: !!session(request) }));
  app.post('/dashboard/api/login',{ bodyLimit: 2048 },async (request,reply) => {
    const now = Date.now(); const previous = attempts.get(request.ip);
    if (previous && previous.until > now && previous.count >= 5) return reply.code(429).send({ error: 'LOGIN_RATE_LIMIT' });
    const parsed = z.object({ password: z.string().max(256) }).strict().safeParse(request.body);
    const candidate = scryptSync(parsed.success ? parsed.data.password : '',salt,32);
    if (!parsed.success || !timingSafeEqual(candidate,password)) {
      if (attempts.size > 128) attempts.clear();
      attempts.set(request.ip,{ count: previous && previous.until > now ? previous.count+1 : 1,until: previous && previous.until > now ? previous.until : now+60_000 });
      return reply.code(401).send({ error: 'INVALID_PASSWORD' });
    }
    attempts.delete(request.ip);
    for (const [id,expires] of sessions) if (expires <= now) sessions.delete(id);
    if (sessions.size >= 20) sessions.delete(sessions.keys().next().value!);
    const id = randomBytes(32).toString('base64url'); sessions.set(id,now+8*3600_000);
    return reply.header('Set-Cookie',cookie(request,id,8*3600)).send({ authenticated: true });
  });
  app.post('/dashboard/api/logout',async (request,reply) => { const id = session(request); if (id) sessions.delete(id); return reply.header('Set-Cookie',cookie(request,'',0)).send({ authenticated: false }); });
  const safe = (operation: (request: FastifyRequest,reply: FastifyReply) => Promise<unknown>) => async (request: FastifyRequest,reply: FastifyReply) => {
    try { return await operation(request,reply); }
    catch (error) {
      const code = error instanceof z.ZodError ? 'INVALID_INPUT' : error instanceof Error && /^(AGENT_OFFLINE|UNKNOWN_SCRIPT|REGISTRY_CHANGED|REGISTRY_UPDATING|ANALYSIS_DISABLED|AGENT_REGISTRY_UNAVAILABLE|UNAUTHORIZED|BUSY|REVISION_CHANGED|REQUEST_CONFLICT|CODEX_AUTH_UNAVAILABLE|CONFIRMATION_REQUIRED|CODEX_BUSY)$/.test(error.message) ? error.message : 'SERVICE_UNAVAILABLE';
      return reply.code(code === 'UNAUTHORIZED' ? 403 : code === 'SERVICE_UNAVAILABLE' ? 503 : 409).send({ error: code });
    }
  };
  if(services.notifications)installNotificationRoutes(app,'/dashboard/api/notifications',services.notifications);
  app.get('/dashboard/notification-panel.js',async(_,reply)=>reply.type('text/javascript').send(await readFile(new URL('../ui/mini/notification-panel.js',import.meta.url),'utf8')));
  app.get('/dashboard/api/state',safe(async () => {
    const snapshot = await services.tasks.store.scripts(services.tasks.agentId);
    const agents = services.registry.list(); const online = services.tasks.online();
    return { agentId: services.tasks.agentId,agents,registry: snapshot ?? null,
      telemetry: snapshot ? services.telemetry.snapshot(snapshot.configRevision,online) : [],
      tasks: await services.tasks.store.list(actor),changes: await services.tasks.store.registryChanges?.(services.tasks.agentId,actor) ?? [],
      registryWritable: services.registryManagement.available(),codexAuth:services.codexAuth?await services.codexAuth.view():{enabled:false},serverTime: new Date().toISOString() };
  }));
  app.get('/dashboard/api/tasks/:id',safe(async (request,reply) => {
    const id = z.object({ id: z.string().uuid() }).parse(request.params).id;
    const task = await services.tasks.store.get(id,actor); return task ?? reply.code(404).send({ error: 'TASK_NOT_FOUND' });
  }));
  app.post('/dashboard/api/tasks',safe(async request => {
    const input = z.object({ projectId: resourceId,scriptId: resourceId,action: taskActionSchema,lines: z.number().int().min(1).max(100).default(50),
      prompt: z.string().min(1).max(2000).optional(),requestId: z.string().uuid() }).strict().parse(request.body);
    return services.tasks.submit(actor,input.action,input.projectId,input.scriptId,input.lines,'dashboard-'+input.requestId,input.prompt);
  }));
  app.post('/dashboard/api/approvals/:id',safe(async (request,reply) => {
    const id = z.object({ id: z.string().uuid() }).parse(request.params).id;
    const { accept } = z.object({ accept: z.boolean() }).strict().parse(request.body);
    return await services.tasks.approve(id,actor,accept) ?? reply.code(409).send({ error: 'APPROVAL_EXPIRED' });
  }));
  app.post('/dashboard/api/workflows/:id',safe(async request=>{
    const {id}=z.object({id:z.string().uuid()}).parse(request.params);const {action,requestId}=z.object({action:z.enum(['code','verify','discard','apply','rollback','script-run']),requestId:z.string().uuid().optional()}).strict().parse(request.body);
    return action==='script-run'?services.tasks.prepareScriptRun(actor,id):services.tasks.prepareWorkflow(actor,id,action,requestId);
  }));
  app.post('/dashboard/api/script-plans',safe(async request=>{
    const input=z.object({projectId:resourceId,scriptId:resourceId,prompt:z.string().min(1).max(2000),entrypoint:z.string().min(1).max(180),ids:z.array(z.string().regex(/^\d{1,20}$/)).max(20).default([]),prepare:z.boolean().default(false),requestId:z.string().uuid()}).strict().parse(request.body);
    return services.tasks.scriptPlan(actor,input.projectId,input.scriptId,{entrypoint:input.entrypoint,ids:input.ids,prepare:input.prepare},input.prompt,input.requestId);
  }));
  app.post('/dashboard/api/service-tests',safe(async request=>{
    const input=z.object({projectId:resourceId,testId:resourceId,credentialId:resourceId.optional(),credentialVersion:z.string().uuid().optional(),requestId:z.string().uuid()}).strict().parse(request.body);
    return services.tasks.serviceTest(actor,input.projectId,input.testId,input.credentialId,input.credentialVersion,input.requestId);
  }));
  app.post('/dashboard/api/credentials',{bodyLimit:12288},safe(async request=>{
    if(!services.credentials)throw new Error('WORKFLOW_UNAVAILABLE');
    const input=credentialRequestSchema.omit({actorId:true}).parse(request.body);return services.credentials.request(input);
  }));
  app.post('/dashboard/api/registry',safe(async request => {
    const input = registryChangeSchema.omit({ actorId: true }).parse(request.body);
    return services.registryManagement.request({ ...input,actorId: actor });
  }));
  app.post('/dashboard/api/cancel/:id',safe(async request => {
    const id = z.object({ id: z.string().uuid() }).parse(request.params).id;
    return { requested: await services.tasks.store.cancel?.(id,actor) ?? false };
  }));
  app.get('/dashboard/api/usage',safe(async () => services.usage.read(services.tasks.agentId)));
  app.get('/dashboard/api/codex/accounts',safe(async()=>services.authGroups?services.authGroups.view():{enabled:false}));
  app.post('/dashboard/api/codex/groups',safe(async request=>{
    const input=z.object({id:z.string().uuid(),sourceAgentId:resourceId,targetAgentIds:z.array(resourceId).min(1).max(8),confirmed:z.boolean(),mode:z.enum(['switch','share']).default('switch')}).strict().parse(request.body);
    if(!services.authGroups)throw new Error('CODEX_AUTH_UNAVAILABLE');return services.authGroups.start(input.id,input.sourceAgentId,input.targetAgentIds,input.confirmed,input.mode);
  }));
  app.post('/dashboard/api/codex/groups/:id/cancel',safe(async request=>{
    const {id}=z.object({id:z.string().uuid()}).parse(request.params);if(!services.authGroups)throw new Error('CODEX_AUTH_UNAVAILABLE');return {requested:await services.authGroups.cancel(id)};
  }));
  app.get('/dashboard/api/codex/auth',safe(async request=>{const {agentId}=z.object({agentId:resourceId.optional()}).strict().parse(request.query);const service=agentId?services.authServices?.get(agentId):services.codexAuth;if(agentId&&!service)throw new Error('CODEX_AUTH_UNAVAILABLE');return service?service.view(true):{enabled:false};}));
  app.post('/dashboard/api/codex/auth',safe(async request=>{
    const input=z.object({id:z.string().uuid(),action:z.enum(['check','connect','switch','logout','test']),agentId:resourceId.optional(),confirmed:z.boolean().default(false)}).strict().parse(request.body);
    const service=input.agentId?services.authServices?.get(input.agentId):services.codexAuth;if(!service)throw new Error('CODEX_AUTH_UNAVAILABLE');return service.request(input.id,input.action,input.confirmed);
  }));
  app.post('/dashboard/api/codex/auth/:id/cancel',safe(async request=>{
    const {id}=z.object({id:z.string().uuid()}).parse(request.params);const {agentId}=z.object({agentId:resourceId.optional()}).strict().parse(request.query);const service=agentId?services.authServices?.get(agentId):services.codexAuth;if(!service)throw new Error('CODEX_AUTH_UNAVAILABLE');return {requested:await service.cancel(id)};
  }));
  app.addHook('onClose',async () => { sessions.clear(); attempts.clear(); });
}
