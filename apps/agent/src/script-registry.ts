import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { registrySnapshotSchema, resourceId, type RegistrySnapshot } from '@remote/protocol';
import { z } from 'zod';

const configSchema = z.object({
  configRevision: z.number().int().positive(), allowedExecutables: z.array(z.string().min(1)).min(1).max(8),
  projects: z.array(z.object({ id: resourceId, name: z.string().min(1).max(80), path: z.string().min(1),
    scripts: z.array(z.object({ id: resourceId, executable: z.string().min(1), args: z.array(z.string().max(1024)).max(32),
      workingDirectory: z.string().min(1), type: z.literal('long-running'),
    }).strict()).max(16),
  }).strict()).min(1).max(8),
}).strict();
export type RegisteredScript = z.infer<typeof configSchema>['projects'][number]['scripts'][number];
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
  constructor(file: string) {
    const config = configSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    const allowed = config.allowedExecutables.map(canonical);
    for (const project of config.projects) {
      project.path = canonical(project.path);
      if (!statSync(project.path).isDirectory()) throw new Error('Invalid project directory');
      if (config.projects.filter(value => value.id === project.id).length !== 1) throw new Error('Duplicate project ID');
      for (const script of project.scripts) {
        script.executable = canonical(script.executable);
        script.workingDirectory = canonical(script.workingDirectory);
        if (!allowed.includes(script.executable) || !statSync(script.executable).isFile()
          || !statSync(script.workingDirectory).isDirectory() || !inside(project.path, script.workingDirectory)
          || /\.(cmd|bat|ps1)$/i.test(script.executable)) throw new Error('Registry policy rejected');
        const key = `${project.id}/${script.id}`;
        if (this.scripts.has(key)) throw new Error('Duplicate script ID');
        this.scripts.set(key, script);
      }
    }
    this.snapshot = registrySnapshotSchema.parse({
      configRevision: createHash('sha256').update(JSON.stringify(config)).digest('hex'),
      projects: config.projects.map(project => ({ id: project.id, name: project.name,
        scripts: project.scripts.map(script => ({ id: script.id, type: script.type })),
      })),
    });
  }
  get(projectId: string, scriptId: string): RegisteredScript | undefined { return this.scripts.get(`${projectId}/${scriptId}`); }
  fingerprint(projectId: string, scriptId: string): string {
    const script = this.get(projectId,scriptId);
    if (!script) throw new Error('Unknown script');
    return createHash('sha256').update(JSON.stringify(script)).digest('hex');
  }
}
