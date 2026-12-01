import { windowsAnalysisFilesystem, type AnalysisAccessContext } from './analysis-paths.js';
import { z } from "zod";
import path from 'node:path';

export const codexExecutionConfigSchema = z.object({
  CODEX_ANALYSIS_WORKSPACE_DIR: z.string().min(1).optional(),
  CODEX_ANALYSIS_DENY_PATHS: z.string().default('[]').superRefine((value, ctx) => {
    try { const paths: unknown = JSON.parse(value); if (!Array.isArray(paths) || paths.length > 64 || !paths.every(item => typeof item === 'string' && (path.isAbsolute(item) || path.win32.isAbsolute(item)))) throw new Error(); }
    catch { ctx.addIssue({ code: 'custom', message: 'Expected a JSON array of private absolute paths' }); }
  }),
  CODEX_ANALYSIS_MODEL: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/).optional(),
  CODEX_WINDOWS_SANDBOX: z.enum(["elevated", "mxc"]).default("elevated"),
});

// Each turn receives evidence as data; live registered projects are denied.
// Windows elevated uses read-only root plus explicit denies; other backends
// retain restricted reads. There is no runtime fallback between these policies.
export function analysisArguments(credentialStore?:'file'|'auto'|'keyring', environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, context: AnalysisAccessContext = {}): string[] {
  const settings = codexExecutionConfigSchema.parse(environment);
  const windowsElevated = platform === 'win32' && settings.CODEX_WINDOWS_SANDBOX === 'elevated';
  const filesystem = windowsElevated
    ? windowsAnalysisFilesystem(environment, context)
    : '{ ":root"="deny", ":minimal"="read", ":workspace_roots"="read" }';
  return ['--ask-for-approval','never','exec','--ignore-user-config','--strict-config','--ephemeral','--json','--skip-git-repo-check',
    '-c','default_permissions="remote-analysis"',
    '-c','permissions.remote-analysis.extends=":read-only"',
    '-c',`permissions.remote-analysis.filesystem=${filesystem}`,
    '-c','permissions.remote-analysis.network.enabled=false',
    '-c','features.shell_tool=false','-c','features.multi_agent=false','-c','features.plugins=false',
    '-c','features.computer_use=false','-c','web_search="disabled"',
    ...(settings.CODEX_ANALYSIS_MODEL ? ['-c',`model=${JSON.stringify(settings.CODEX_ANALYSIS_MODEL)}`] : []),
    ...(platform === 'win32' ? ['-c',`windows.sandbox=${JSON.stringify(settings.CODEX_WINDOWS_SANDBOX)}`] : []),...(credentialStore?['-c',`cli_auth_credentials_store="${credentialStore}"`]:[]),'-'];
}
export function analysisEnvironment(): NodeJS.ProcessEnv {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|HOMEDRIVE|HOMEPATH|HOME|LANG|TZ|CODEX_HOME)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
}

export function analysisConfigOverrides(environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, context: AnalysisAccessContext = {}): string[] {
  const args = analysisArguments(undefined, environment, platform, context); const config: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '-c') config.push('-c', args[++i]!);
  return config;
}
