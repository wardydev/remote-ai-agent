import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { redactText, MAX_PAYLOAD_BYTES,registrySnapshotSchema, resourceId, scriptDefinitionSchema, type RegistrySnapshot, type RegistryChange, type RegistryChangeResult } from '@remote/protocol';
import { z } from 'zod';
import { discoverServiceTests } from './service-discovery.js';

const configSchema = z.object({
  configRevision: z.number().int().positive(), allowedExecutables: z.array(z.string().min(1)).min(1).max(8),
  lastChangeId: z.string().uuid().optional(),
  projects: z.array(z.object({ id: resourceId, name: z.string().min(1).max(80), path: z.string().min(1),
    takeoverConfirmed: z.boolean().default(true),
    analysis: z.object({ enabled: z.boolean(), sourceFiles: z.array(z.string().min(1).max(200)).max(20).default([]),timeoutMs: z.number().int().min(10_000).max(120_000).default(90_000) }).strict().optional(),
    coding:z.object({enabled:z.boolean().default(false),files:z.array(z.string().min(1).max(180)).min(1).max(8).optional(),verify:z.object({executable:z.string().min(1),args:z.array(z.string().max(200)).max(16)}).strict().optional()}).strict().optional(),
    serviceTests:z.array(z.object({id:resourceId,name:z.string().min(1).max(80),scriptId:resourceId,url:z.string().url(),method:z.enum(['GET','POST']).default('GET'),effect:z.string().min(1).max(300),expectedStatus:z.number().int().min(100).max(599).default(200),cookiePlacement:z.enum(['header','json']).default('header'),cookieField:resourceId.default('cookie'),assertions:z.array(z.object({path:z.string().max(80).regex(/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*){0,4}$/),equals:z.union([z.boolean(),z.enum(['ok','success','failed','error','premium','free','active','inactive'])])}).strict()).max(4).default([]),body:z.record(z.unknown()).optional()}).strict()).max(16).default([]),
    scripts: z.array(z.object({ id: resourceId, executable: z.string().min(1), args: z.array(z.string().max(1024)).max(32),
      workingDirectory: z.string().min(1), type: z.literal('long-running'),
      role: z.enum(['api','bot-login','worker']).default('worker'), dependsOn: z.array(resourceId).max(16).default([]),
      health: z.object({ url: z.string().url(),port: z.number().int().min(1).max(65535),startupTimeoutMs: z.number().int().min(1000).max(45_000).default(30_000) }).strict().optional(),
      quietAfterSeconds: z.number().int().min(120).max(86400).default(900),
      name: z.string().min(2).max(80).optional(),aliases: scriptDefinitionSchema.innerType().shape.aliases.optional(),enabled: z.boolean().optional(),
      runtime: z.enum(['php','node']).optional(),entrypoint: z.string().max(180).optional(),managedByDashboard: z.boolean().optional(),
    }).strict()).max(16),
  }).strict()).min(1).max(8),
}).strict();
export type RegisteredScript = z.infer<typeof configSchema>['projects'][number]['scripts'][number];
export type RegisteredProject = z.infer<typeof configSchema>['projects'][number];
function canonical(value: string): string {
  if (!path.isAbsolute(value)) throw new Error('Registry paths must be absolute');
  return realpathSync(value);
}
function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
export class ScriptRegistry {
  snapshot: RegistrySnapshot;
  private config: z.infer<typeof configSchema>;
  private readonly scripts = new Map<string, RegisteredScript>();
  private readonly projects = new Map<string, RegisteredProject>();
  constructor(private readonly file: string,input?: unknown) {
    const config = configSchema.parse(input ?? JSON.parse(readFileSync(file, 'utf8')));
    this.config = config;
    const configuredTests = new Map(config.projects.map(project=>[project.id,project.serviceTests]));
    const allowed = config.allowedExecutables.map(canonical);
    for (const project of config.projects) {
      project.path = canonical(project.path);
      if (!statSync(project.path).isDirectory()) throw new Error('Invalid project directory');
      if (config.projects.filter(value => value.id === project.id).length !== 1) throw new Error('Duplicate project ID');
      this.projects.set(project.id,project);
      for (const script of project.scripts) {
        script.executable = canonical(script.executable);
        script.workingDirectory = canonical(script.workingDirectory);
        if (!allowed.includes(script.executable) || !statSync(script.executable).isFile()
          || !statSync(script.workingDirectory).isDirectory() || !inside(project.path, script.workingDirectory)
          || /\.(cmd|bat|ps1)$/i.test(script.executable)) throw new Error('Registry policy rejected');
        const key = `${project.id}/${script.id}`;
        if (this.scripts.has(key)) throw new Error('Duplicate script ID');
        this.scripts.set(key, script);
        if (script.health) {
          const url = new URL(script.health.url);
          if (url.protocol !== 'http:' || !['127.0.0.1','localhost'].includes(url.hostname) || url.pathname !== '/health'
            || url.username || url.password || url.search || url.hash || Number(url.port) !== script.health.port) throw new Error('Only registered loopback /health is allowed');
        }
      }
      if (project.coding) for (const file of project.coding.files??[]) if (!project.analysis?.sourceFiles.includes(file)) throw new Error('Coding files must be included in analysis source allowlist');
      if(project.coding?.verify&&redactText(JSON.stringify(project.coding.verify.args))!==JSON.stringify(project.coding.verify.args))throw new Error('Verification args must not contain credentials');
      if (project.coding?.verify && (!allowed.includes(canonical(project.coding.verify.executable)) || /\.(cmd|bat|ps1)$/i.test(project.coding.verify.executable))) throw new Error('Verification executable is not allowed');
      project.serviceTests = discoverServiceTests(project);
      const testIds = new Set<string>();
      for (const test of project.serviceTests) {
        const url = new URL(test.url);
        if (testIds.has(test.id) || !project.scripts.some(script=>script.id===test.scriptId) || url.username || url.password || url.hash || url.search || (url.protocol !== 'https:' && !(url.protocol==='http:' && ['127.0.0.1','localhost'].includes(url.hostname))) || (test.cookiePlacement==='json' && test.method!=='POST')) throw new Error('Service test policy rejected');
        if(test.body&&Buffer.byteLength(JSON.stringify(test.body))>16384)throw new Error('Service body too large');
        testIds.add(test.id);
      }
      const visit = (id: string, chain: string[]): void => {
        if (chain.includes(id)) throw new Error('Dependency cycle');
        const target = project.scripts.find(script => script.id === id);
        if (!target) throw new Error('Unknown dependency');
        for (const dependency of target.dependsOn) visit(dependency,[...chain,id]);
      };
      for (const script of project.scripts) visit(script.id,[]);
      for (const script of project.scripts) if (script.enabled !== false && script.dependsOn.some(id => project.scripts.find(value => value.id === id)?.enabled === false)) throw new Error('Enabled dependency required');
      for (const source of project.analysis?.sourceFiles ?? []) {
        if (path.isAbsolute(source) || source.split(/[\\/]/).some(part => ['..','.env','.git','node_modules','uploads','temp-test-html','.codex','.agents'].includes(part))
          || /cookie|credential|secret|\.env|\.pem|\.key|state|results/i.test(source) || !/\.(php|[cm]?js|ts|json)$/i.test(source)) throw new Error('Analysis source allowlist rejected');
      }
    }
    this.snapshot = registrySnapshotSchema.parse({
      configRevision: createHash('sha256').update(JSON.stringify(config)).digest('hex'),
      projects: config.projects.map(project => ({ id: project.id, name: project.name,
        verifyCommand:project.coding?.verify?path.basename(project.coding.verify.executable)+' '+JSON.stringify(project.coding.verify.args):undefined,
        codingEnabled:project.coding?.enabled??project.analysis?.enabled??false,serviceTests:project.serviceTests.map(({id,name,scriptId,method,url,effect})=>({id,name,scriptId,method,url,effect})),
        takeoverConfirmed: project.takeoverConfirmed,analysisEnabled: project.analysis?.enabled ?? false,
        runtimes: this.runtimes(),
        scripts: project.scripts.map(script => ({ id: script.id, type: script.type,role: script.role,dependsOn: script.dependsOn,
          name: script.name,aliases: script.aliases,enabled: script.enabled,runtime: script.runtime,entrypoint: script.entrypoint,
          quietAfterSeconds: script.quietAfterSeconds,managedByDashboard: script.managedByDashboard,
        })),
      })),
    });
    // Persist canonical operator config only; discovered endpoints are refreshed from source.
    this.config = structuredClone(config);
    for(const project of this.config.projects)project.serviceTests=configuredTests.get(project.id)!;
    if (Buffer.byteLength(JSON.stringify(this.snapshot)) > MAX_PAYLOAD_BYTES-512) throw new Error('Registry snapshot exceeds transport capacity');
  }
  private executable(runtime: 'php' | 'node'): string | undefined {
    return this.config.allowedExecutables.map(canonical).find(file => runtime === 'php' ? /^php(?:\.exe)?$/i.test(path.basename(file)) : file === realpathSync(process.execPath));
  }
  private runtimes(): Array<'php'|'node'> { return (['php','node'] as const).filter(runtime => !!this.executable(runtime)); }
  runtimeExecutable(runtime:'node'|'php'):string|undefined{return this.executable(runtime);}
  get(projectId: string, scriptId: string): RegisteredScript | undefined { const value = this.scripts.get(`${projectId}/${scriptId}`); return value?.enabled === false ? undefined : value; }
  project(id: string): RegisteredProject | undefined { return this.projects.get(id); }
  fingerprint(projectId: string, scriptId: string): string {
    const script = this.get(projectId,scriptId);
    if (!script) throw new Error('Unknown script');
    const { name,aliases,enabled,runtime,entrypoint,managedByDashboard,...execution } = script;
    return createHash('sha256').update(JSON.stringify(execution)).digest('hex');
  }
  registerProject(input:{id:string;name:string;path:string}):void {
    if(this.projects.has(input.id))throw new Error('PROJECT_EXISTS');
    const disk=new ScriptRegistry(this.file);if(disk.snapshot.configRevision!==this.snapshot.configRevision)throw new Error('REGISTRY_CHANGED');
    const next=structuredClone(this.config);next.configRevision++;next.projects.push({...input,takeoverConfirmed:true,scripts:[],serviceTests:[],analysis:{enabled:true,sourceFiles:[],timeoutMs:90000}});
    const candidate=new ScriptRegistry(this.file,next),temporary=this.file+'.'+Date.now()+'.tmp';
    try{writeFileSync(temporary,JSON.stringify(next,null,2)+'\n',{flag:'wx',mode:0o600,flush:true});renameSync(temporary,this.file);}catch(error){try{unlinkSync(temporary);}catch{}throw error;}
    this.config=candidate.config;this.snapshot=candidate.snapshot;this.projects.clear();this.scripts.clear();
    for(const[id,p]of candidate.projects)this.projects.set(id,p);for(const[id,s]of candidate.scripts)this.scripts.set(id,s);
  }
  lastChangeId(): string | undefined { return this.config.lastChangeId; }
  apply(change: RegistryChange,isStopped: (key: string) => boolean): RegistryChangeResult {
    const result = (status: RegistryChangeResult['status'],code: RegistryChangeResult['code']): RegistryChangeResult => ({ id: change.id,status,code,configRevision: this.snapshot.configRevision });
    if (this.config.lastChangeId === change.id) return result('applied','APPLIED');
    if (change.baseRevision !== this.snapshot.configRevision) return result('rejected','REVISION_CHANGED');
    try { if (JSON.stringify(new ScriptRegistry(this.file).config) !== JSON.stringify(this.config)) return result('rejected','REVISION_CHANGED'); }
    catch { return result('rejected','WRITE_FAILED'); }
    const next = structuredClone(this.config); const project = next.projects.find(value => value.id === change.projectId);
    if (!project) return result('rejected','INVALID_SCRIPT');
    const definition = scriptDefinitionSchema.safeParse(change.definition); if (!definition.success) return result('rejected','INVALID_SCRIPT');
    const d = definition.data; const existing = project.scripts.find(value => value.id === d.id);
    if (existing && !existing.managedByDashboard) return result('rejected','INVALID_SCRIPT');
    if (existing && !isStopped(`${project.id}/${d.id}`)) return result('rejected','PROCESS_NOT_STOPPED');
    try {
      const executable = this.executable(d.runtime); if (!executable) return result('rejected','INVALID_SCRIPT');
      const entrypoint = canonical(path.join(project.path,d.entrypoint));
      if (!inside(project.path,entrypoint) || !statSync(entrypoint).isFile()) return result('rejected','INVALID_SCRIPT');
      const script: RegisteredScript = { id: d.id,name: d.name,aliases: d.aliases,enabled: d.enabled,runtime: d.runtime,entrypoint: d.entrypoint,managedByDashboard: true,
        executable,args: [entrypoint],workingDirectory: project.path,type: 'long-running',role: 'worker',dependsOn: d.dependsOn,quietAfterSeconds: d.quietAfterSeconds };
      if (existing) project.scripts[project.scripts.indexOf(existing)] = script; else project.scripts.push(script);
      next.configRevision++; next.lastChangeId = change.id;
      let candidate: ScriptRegistry;
      try { candidate = new ScriptRegistry(this.file,next); } catch (error) { return result('rejected',error instanceof Error && /dependency/i.test(error.message) ? 'DEPENDENCY_CONFLICT' : 'INVALID_SCRIPT'); }
      // Validate everything before atomic replacement. Existing registry is never
      // truncated; a crash after rename is recovered using lastChangeId.
      const temporary = this.file+'.'+change.id+'.tmp';
      try { writeFileSync(temporary,JSON.stringify(next,null,2)+'\n',{ flag: 'wx',mode: 0o600,flush: true }); renameSync(temporary,this.file); }
      catch { try { unlinkSync(temporary); } catch {} return result('rejected','WRITE_FAILED'); }
      this.config = candidate.config; this.snapshot = candidate.snapshot;
      this.scripts.clear(); for (const [key,value] of candidate.scripts) this.scripts.set(key,value);
      this.projects.clear(); for (const [key,value] of candidate.projects) this.projects.set(key,value);
      return result('applied','APPLIED');
    } catch { return result('rejected','INVALID_SCRIPT'); }
  }
}
