import { z } from "zod";

export const codexExecutionConfigSchema = z.object({
  CODEX_ANALYSIS_MODEL: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/).optional(),
  CODEX_WINDOWS_SANDBOX: z.enum(["elevated", "mxc"]).default("elevated"),
});

// Each turn receives evidence as data, never access to the live project. No CLI
// fallback relaxes these restrictions if an installed version rejects them.
export function analysisArguments(credentialStore?:'file'|'auto'|'keyring', environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const settings = codexExecutionConfigSchema.parse(environment);
  return ['--ask-for-approval','never','exec','--ignore-user-config','--strict-config','--ephemeral','--json','--skip-git-repo-check',
    '-c','default_permissions="remote-analysis"',
    '-c','permissions.remote-analysis.extends=":read-only"',
    '-c','permissions.remote-analysis.filesystem={ ":root"="deny", ":minimal"="read", ":workspace_roots"="read" }',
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

export function analysisConfigOverrides(environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const args = analysisArguments(undefined, environment, platform); const config: string[] = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '-c') config.push('-c', args[++i]!);
  return config;
}
