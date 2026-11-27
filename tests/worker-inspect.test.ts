import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { expect, it } from 'vitest';
import { ExecutionLedger } from '../apps/agent/src/ledger.js';
import type { ScriptTask } from '../packages/protocol/src/index.js';

it('inspects an existing ledger while its Agent lease is held without changing tasks or processes',() => {
  const directory = mkdtempSync(path.join(os.tmpdir(),'remote-inspect-'));
  const ledger = new ExecutionLedger(path.join(directory,'agent.sqlite'));
  try {
    const executable = realpathSync(process.execPath); const registryFile = path.join(directory,'registry.json');
    writeFileSync(registryFile,JSON.stringify({ configRevision: 1,allowedExecutables: [executable],projects: [{ id: 'poc',name: 'Fixture',path: directory,scripts: [{ id: 'dummy',executable,args: [],workingDirectory: directory,type: 'long-running' }] }] }));
    const task: ScriptTask = { id: randomUUID(),actorId: '123',expiresAt: new Date(Date.now()+120000).toISOString(),payload: { projectId: 'poc',scriptId: 'dummy',action: 'start',lines: 50,configRevision: 'a'.repeat(64) } };
    ledger.accept(task); ledger.saveProcess({ key: 'poc/dummy',taskId: task.id,identity: null,children: [],status: 'unknown' });
    const previous = ledger.process('poc/dummy'); const events = ledger.outbox();
    const output = execFileSync(process.execPath,['--import','tsx',fileURLToPath(new URL('../scripts/inspect-worker.ts',import.meta.url)),'poc/dummy'],{
      encoding: 'utf8',timeout: 20000,stdio: ['ignore','pipe','pipe'],env: { ...process.env,ENV_FILE: path.join(directory,'no-env'),AGENT_DATA_DIR: directory,SCRIPT_REGISTRY_FILE: registryFile,AGENT_TOKEN: 'secret-not-to-print' },
    });
    const parsed = JSON.parse(output); expect(parsed.target).toBe('poc/dummy'); expect(parsed.expectedRoot).toBeNull();
    expect(parsed.unfinishedTasks).toEqual([{ id: task.id,action: 'start',status: 'accepted' }]); expect(output).not.toContain('secret-not-to-print');
    expect(ledger.get(task.id)?.status).toBe('accepted'); expect(ledger.process('poc/dummy')).toEqual(previous); expect(ledger.outbox()).toEqual(events); ledger.renew();
  } finally { ledger.close(); rmSync(directory,{ recursive: true,force: true }); }
});
