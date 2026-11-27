import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { registrySnapshotSchema, resourceId, type RegistrySnapshot } from '@remote/protocol';
import { z } from 'zod';

const configSchema = z.object({
  configRevision: z.number().int().positive(), allowedExecutables: z.array(z.string().min(1)).min(1).max(8),
  projects: z.array(z.object({ id: resourceId, name: z.string().min(1).max(80), path: z.string().min(1),
    takeoverConfirmed: z.boolean().default(true),
    analysis: z.object({ enabled: z.boolean(), sourceFiles: z.array(z.string().min(1).max(200)).max(20),timeoutMs: z.number().int().min(10_000).max(120_000).default(90_000) }).strict().optional(),
    scripts: z.array(z.object({ id: resourceId, executable: z.string().min(1), args: z.array(z.string().max(1024)).max(32),
      workingDirectory: z.string().min(1), type: z.literal('long-running'),
      role: z.enum(['api','bot-login','worker']).default('worker'), dependsOn: z.array(resourceId).max(16).default([]),
      health: z.object({ url: z.string().url(),port: z.number().int().min(1).max(65535),startupTimeoutMs: z.number().int().min(1000).max(45_000).default(30_000) }).strict().optional(),
      quietAfterSeconds: z.number().int().min(120).max(86400).default(900),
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
  readonly snapshot: RegistrySnapshot;
  private readonly scripts = new Map<string, RegisteredScript>();
  private readonly projects = new Map<string, RegisteredProject>();
  constructor(file: string) {
    const config = configSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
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
      const visit = (id: string, chain: string[]): void => {
        if (chain.includes(id)) throw new Error('Dependency cycle');
        const target = project.scripts.find(script => script.id === id);
        if (!target) throw new Error('Unknown dependency');
        for (const dependency of target.dependsOn) visit(dependency,[...chain,id]);
      };
      for (const script of project.scripts) visit(script.id,[]);
      for (const source of project.analysis?.sourceFiles ?? []) {
        if (path.isAbsolute(source) || source.split(/[\\/]/).some(part => ['..','.env','.git','node_modules','uploads','temp-test-html','.codex','.agents'].includes(part))
          || /cookie|credential|secret|\.env|\.pem|\.key|state|results/i.test(source) || !/\.(php|[cm]?js|ts|json)$/i.test(source)) throw new Error('Analysis source allowlist rejected');
      }
    }
    this.snapshot = registrySnapshotSchema.parse({
      configRevision: createHash('sha256').update(JSON.stringify(config)).digest('hex'),
      projects: config.projects.map(project => ({ id: project.id, name: project.name,
        takeoverConfirmed: project.takeoverConfirmed,analysisEnabled: project.analysis?.enabled ?? false,
        scripts: project.scripts.map(script => ({ id: script.id, type: script.type,role: script.role,dependsOn: script.dependsOn })),
      })),
    });
  }
  get(projectId: string, scriptId: string): RegisteredScript | undefined { return this.scripts.get(`${projectId}/${scriptId}`); }
  project(id: string): RegisteredProject | undefined { return this.projects.get(id); }
  fingerprint(projectId: string, scriptId: string): string {
    const script = this.get(projectId,scriptId);
    if (!script) throw new Error('Unknown script');
    return createHash('sha256').update(JSON.stringify(script)).digest('hex');
  }
}
