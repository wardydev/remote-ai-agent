import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import { resourceId } from '../packages/protocol/src/index.js';
import { agentConfigSchema } from '../apps/agent/src/config.js';
import { ExecutionLedger } from '../apps/agent/src/ledger.js';
import { NativeProcessInspector, sameProcess } from '../apps/agent/src/processes.js';
import { ScriptRegistry } from '../apps/agent/src/script-registry.js';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../.env.agent',import.meta.url)) });
const config = agentConfigSchema.safeParse(process.env);
const [key,confirm,...extra] = process.argv.slice(2);
const parts = key?.split('/') ?? [];
if (!config.success || !config.data.AGENT_DATA_DIR || !config.data.SCRIPT_REGISTRY_FILE || parts.length !== 2
  || !parts.every(value => resourceId.safeParse(value).success) || confirm !== '--confirm-tree-stopped' || extra.length) {
  console.error('Usage: pnpm worker:resolve <project>/<script> --confirm-tree-stopped. Stop Agent and manually verify ALL worker descendants are stopped first.');
  process.exit(1);
}
let ledger: ExecutionLedger | undefined;
try {
  const registry = new ScriptRegistry(config.data.SCRIPT_REGISTRY_FILE);
  if (!registry.get(parts[0]!,parts[1]!)) throw new Error('Unknown script');
  ledger = new ExecutionLedger(path.join(config.data.AGENT_DATA_DIR,'agent.sqlite'));
  const managed = ledger.process(key!);
  const observed = await new NativeProcessInspector().list();
  const identities = [...(managed?.identity ? [managed.identity] : []),...(managed?.children ?? [])];
  for (const entry of ledger.unfinished()) if (`${entry.task.payload.projectId}/${entry.task.payload.scriptId}` === key) {
    const identity = ledger.analysisJob(entry.task.id)?.identity;
    if (identity) identities.push(identity);
  }
  if (identities.some(value => observed.some(current => sameProcess(value,current)))) throw new Error('Recorded process tree is still alive');
  // An unidentified/orphaned descendant cannot be disproved from a lost PID.
  // The explicit local flag is the operator's assertion for that remaining gap.
  ledger.resolveStopped(key!);
  console.log('Local recovery audited. Unknown tasks closed as failed; restart Agent to deliver their results. No task was retried.');
} catch {
  console.error('Recovery refused. Check Agent lease (wait 30s after crash), registry, permissions, and whether recorded processes are still alive.');
  process.exitCode = 1;
} finally { ledger?.close(); }
