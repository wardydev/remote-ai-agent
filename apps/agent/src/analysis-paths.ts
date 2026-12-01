import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export type AnalysisAccessContext = { workspace?: string; dataDirectory?: string; privatePaths?: string[] };
export function analysisWorkspaceRoot(dataDirectory: string, environment: NodeJS.ProcessEnv = process.env): string {
  const root = environment.CODEX_ANALYSIS_WORKSPACE_DIR || path.join(os.tmpdir(), 'remote-ai-agent-analysis-'+createHash('sha256').update(path.resolve(dataDirectory)).digest('hex').slice(0,16));
  if (!path.isAbsolute(root)) throw new Error('INVALID_ANALYSIS_WORKSPACE');
  return root;
}

export function windowsAnalysisDenyPaths(environment: NodeJS.ProcessEnv, context: AnalysisAccessContext = {}, exists: (value: string) => boolean = existsSync): string[] {
  const p = path.win32;
  const home = environment.USERPROFILE || environment.HOME || os.homedir();
  const codexHome = environment.CODEX_HOME || p.join(home, '.codex');
  const extra: unknown = JSON.parse(environment.CODEX_ANALYSIS_DENY_PATHS || '[]');
  if (!Array.isArray(extra) || extra.length > 64 || !extra.every(value => typeof value === 'string' && p.isAbsolute(value))) throw new Error('INVALID_ANALYSIS_DENY_PATHS');
  const projects: string[] = [];
  if (environment.SCRIPT_REGISTRY_FILE && exists(environment.SCRIPT_REGISTRY_FILE)) {
    if (statSync(environment.SCRIPT_REGISTRY_FILE).size > 1_048_576) throw new Error('REGISTRY_TOO_LARGE');
    const registry = JSON.parse(readFileSync(environment.SCRIPT_REGISTRY_FILE, 'utf8'));
    if (!Array.isArray(registry.projects) || registry.projects.length > 1000 || !registry.projects.every((project: any) => typeof project.path === 'string' && p.isAbsolute(project.path))) throw new Error('INVALID_ANALYSIS_REGISTRY');
    projects.push(...registry.projects.map((project: {path: string}) => project.path));
  }
  const candidates = [process.cwd(), context.dataDirectory || environment.AGENT_DATA_DIR, environment.SCRIPT_REGISTRY_FILE,
    environment.ENV_FILE, ...projects, ...(context.privatePaths || []), ...extra,
    ...['.ssh','.aws','.azure','.kube','.gnupg','.config','.npm'].map(name => p.join(home,name)),
    ...['auth.json','config.toml','.credentials.json','.sandbox-secrets'].map(name => p.join(codexHome,name))];
  for (const location of [environment.APPDATA, environment.LOCALAPPDATA]) if (location) {
    for (const name of ['Credentials','Protect','Vault']) candidates.push(p.join(location, 'Microsoft', name));
  }
  // Do not materialize nonexistent secret files as directories via Windows ACL
  // setup. Recompute on every launch; deny existing private directories wholesale.
  const result = [...new Set(candidates.filter((value): value is string => !!value).map(value => p.normalize(value)))].filter(value => p.isAbsolute(value) && exists(value));
  for (const denied of result) {
    const root = p.parse(denied).root;
    if (denied.toLowerCase() === root.toLowerCase()) throw new Error('DENIED_FILESYSTEM_ROOT');
    if (context.workspace) {
      const relative = p.relative(denied, p.resolve(context.workspace));
      if (!relative || (!relative.startsWith('..'+p.sep) && relative !== '..' && !p.isAbsolute(relative))) throw new Error('WORKSPACE_INSIDE_PRIVATE_PATH');
    }
  }
  if (result.length > 128 || JSON.stringify(result).length > 12000) throw new Error('ANALYSIS_DENY_LIST_TOO_LARGE');
  return result.sort();
}

export function windowsAnalysisFilesystem(environment: NodeJS.ProcessEnv, context: AnalysisAccessContext = {}, exists: (value: string) => boolean = existsSync): string {
  return '{ '+['":root"="read"', '":minimal"="read"', '":workspace_roots"="read"',
    ...windowsAnalysisDenyPaths(environment, context, exists).map(value => `${JSON.stringify(value)}="deny"`)].join(', ')+' }';
}
