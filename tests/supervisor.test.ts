import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { approvalSignature, type ScriptTask } from '../packages/protocol/src/index.js';
import { ExecutionLedger, type ProcessIdentity } from '../apps/agent/src/ledger.js';
import { WorkerLogs, sanitize } from '../apps/agent/src/logs.js';
import { ScriptRegistry } from '../apps/agent/src/script-registry.js';
import { ScriptSupervisor, workerEnvironment } from '../apps/agent/src/supervisor.js';
import { descendants, sameProcess } from '../apps/agent/src/processes.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });
function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(),'remote-supervisor-'));
  cleanups.push(() => rmSync(directory,{ recursive: true,force: true }));
  const file = path.join(directory,'registry.json');
  const executable = realpathSync(process.execPath);
  const config = { configRevision: 1,allowedExecutables: [executable], projects: [{ id: 'poc',name: 'Dummy',path: directory,
    scripts: [{ id: 'dummy',executable,args: ['worker.mjs'],workingDirectory: directory,type: 'long-running' }] }] };
  writeFileSync(file,JSON.stringify(config));
  const registry = new ScriptRegistry(file);
  const ledger = new ExecutionLedger(path.join(directory,'agent.sqlite'));
  cleanups.push(() => ledger.close());
  const logs = new WorkerLogs(path.join(directory,'logs'),['super-secret-value'],128);
  let running: ProcessIdentity[] = [];
  const identity = { pid: 12345,parentPid: 1,createdAt: 'test-created-at',executable };
  const stopTree = vi.fn(async () => { running = []; });
  const inspector = { list: vi.fn(async () => running),stopTree };
  const launch = vi.fn(() => {
    running = [identity];
    const child = Object.assign(new EventEmitter(), { pid: identity.pid,exitCode: null,unref: vi.fn() });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  const secret = 'local-secret'.repeat(5);
  const supervisor = new ScriptSupervisor(registry,ledger,logs,secret,inspector,launch as unknown as typeof spawn);
  function task(action: ScriptTask['payload']['action'] = 'start', approved = true): ScriptTask {
    const value: ScriptTask = { id: randomUUID(),actorId: '123',expiresAt: new Date(Date.now()+120_000).toISOString(),
      payload: { action,projectId: 'poc',scriptId: 'dummy',configRevision: registry.snapshot.configRevision,lines: 50 } };
    if (approved && ['stop','restart'].includes(action)) {
      value.approval = { id: randomUUID(),expiresAt: value.expiresAt,signature: 'a'.repeat(64) };
      value.approval.signature = approvalSignature(value,secret);
    }
    return value;
  }
  return { directory,file,config,registry,ledger,logs,inspector,launch,supervisor,task,identity,setRunning(values: ProcessIdentity[]) { running = values; } };
}
describe('registered script supervisor with simulated OS process inspection', () => {
  it('spawns once, persists identity, and returns existing state on another start', async () => {
    const f = fixture(); const first = f.task();
    await f.supervisor.execute(first);
    await f.supervisor.execute(first);
    await f.supervisor.execute(f.task());
    expect(f.launch).toHaveBeenCalledTimes(1);
    expect(f.ledger.get(first.id)?.result?.code).toBe('STARTED');
    expect(f.ledger.process('poc/dummy')?.identity).toEqual(f.identity);
    const options = f.launch.mock.calls[0] as unknown as [string,string[],{ shell: boolean; env: NodeJS.ProcessEnv }];
    expect(options[2].shell).toBe(false);
  });
  it('rejects expired and changed-registry requests while accepting a clear unsigned stop', async () => {
    const f = fixture();
    const expired = { ...f.task(),expiresAt: new Date(Date.now()-1000).toISOString() };
    const changed = f.task(); changed.payload.configRevision = 'f'.repeat(64);
    const noApproval = f.task('stop',false);
    for (const request of [expired,changed,noApproval]) await f.supervisor.execute(request);
    expect(f.launch).not.toHaveBeenCalled(); expect(f.inspector.stopTree).not.toHaveBeenCalled();
    expect(f.ledger.get(expired.id)?.result?.code).toBe('EXPIRED');
    expect(f.ledger.get(changed.id)?.result?.code).toBe('CONFIG_CHANGED');
    expect(f.ledger.get(noApproval.id)?.result?.code).toBe('NOT_RUNNING');
  });
  it('stops verified process trees without approval and captures descendant identities', async () => {
    const f = fixture(); await f.supervisor.execute(f.task());
    const child = { ...f.identity,pid: 23456,parentPid: f.identity.pid,createdAt: 'child' };
    f.setRunning([f.identity,child]);
    const stop = f.task('stop',false); await f.supervisor.execute(stop);
    expect(f.inspector.stopTree).toHaveBeenCalledWith(f.identity,[child]);
    expect(f.ledger.get(stop.id)?.result?.processStatus).toBe('stopped');
  });
  it('does not start again if task expires after the stop phase of restart', async () => {
    const f = fixture(); await f.supervisor.execute(f.task());
    const request = f.task('restart',false);
    f.inspector.stopTree.mockImplementation(async () => {
      f.setRunning([]);
      vi.spyOn(Date,'now').mockReturnValue(Date.parse(request.expiresAt)+1);
      f.ledger.renew();
    });
    await f.supervisor.execute(request);
    expect(f.launch).toHaveBeenCalledTimes(1);
    expect(f.ledger.get(request.id)?.status).toBe('failed');
    expect(f.ledger.get(request.id)?.result).toEqual({ code: 'EXPIRED',processStatus: 'stopped' });
  });
  it('does not kill a reused PID or duplicate an uncertain process', async () => {
    const f = fixture(); await f.supervisor.execute(f.task());
    f.setRunning([{ ...f.identity,createdAt: 'reused-pid' }]);
    const stop = f.task('stop',false); await f.supervisor.execute(stop);
    expect(f.inspector.stopTree).not.toHaveBeenCalled();
    expect(f.ledger.get(stop.id)?.status).toBe('unknown');
    await f.supervisor.execute(f.task());
    expect(f.launch).toHaveBeenCalledTimes(1);
  });
  it('does not treat a managed process with different configured arguments as the requested script', async () => {
    const f = fixture(); await f.supervisor.execute(f.task());
    const managed = f.ledger.process('poc/dummy')!;
    f.ledger.saveProcess({ ...managed,configurationHash: 'different-arguments' });
    const request = f.task(); await f.supervisor.execute(request);
    expect(f.ledger.get(request.id)?.result?.code).toBe('CONFIG_CHANGED');
    expect(f.ledger.get(request.id)?.status).toBe('failed');
    expect(f.launch).toHaveBeenCalledTimes(1);
  });
  it('preserves uncertainty in the crash gap before a process identity was persisted', async () => {
    const f = fixture();
    f.ledger.saveProcess({ key: 'poc/dummy',taskId: randomUUID(),identity: null,children: [],status: 'unknown' });
    const request = f.task(); await f.supervisor.execute(request);
    expect(f.launch).not.toHaveBeenCalled();
    expect(f.ledger.get(request.id)?.status).toBe('unknown');
  });
  it('reconciles a recovered task against a persisted live process without spawning again', async () => {
    const f = fixture(); const request = f.task();
    f.ledger.accept(request); f.ledger.emit(request.id,'unknown');
    f.ledger.saveProcess({ key: 'poc/dummy',taskId: request.id,identity: f.identity,children: [],status: 'running' });
    f.setRunning([f.identity]);
    await f.supervisor.reconcile([request.id]);
    expect(f.ledger.get(request.id)?.status).toBe('completed');
    expect(f.launch).not.toHaveBeenCalled();
  });
  it('fails work interrupted before any spawn marker instead of executing it on recovery', async () => {
    const f = fixture(); const request = f.task();
    f.ledger.accept(request); f.ledger.emit(request.id,'unknown');
    await f.supervisor.reconcile([request.id]);
    expect(f.ledger.get(request.id)?.status).toBe('failed');
    expect(f.launch).not.toHaveBeenCalled();
  });
  it('rotates local logs and redacts secrets before returning tail output', () => {
    const f = fixture();
    writeFileSync(f.logs.file('poc/dummy'),'password="hello world"\nBearer abcdefghij\nsuper-secret-value\n'+'x'.repeat(200));
    const text = f.logs.tail('poc/dummy',100);
    expect(text).not.toContain('hello world'); expect(text).not.toContain('abcdefghij'); expect(text).not.toContain('super-secret-value');
    f.logs.rotate('poc/dummy');
    expect(readFileSync(f.logs.file('poc/dummy'),'utf8')).toBe('');
    expect(readFileSync(f.logs.file('poc/dummy')+'.1','utf8')).toContain('password=');
  });
  it('withholds incomplete log lines until full-secret redaction is possible', () => {
    const f = fixture();
    writeFileSync(f.logs.file('poc/dummy'),'prefix super-secret-val');
    expect(f.logs.tail('poc/dummy',10)).not.toContain('super-secret-val');
    appendFileSync(f.logs.file('poc/dummy'),'ue\n');
    expect(f.logs.tail('poc/dummy',10)).toContain('[REDACTED]');
    expect(f.logs.tail('poc/dummy',10)).not.toContain('super-secret-value');
  });
  it('rejects relative paths and executables outside the local allowlist', () => {
    const f = fixture();
    writeFileSync(f.file,JSON.stringify({ ...f.config,allowedExecutables: [path.join(f.directory,'missing.exe')] }));
    expect(() => new ScriptRegistry(f.file)).toThrow();
    writeFileSync(f.file,JSON.stringify({ ...f.config,projects: [{ ...f.config.projects[0],path: './relative' }] }));
    expect(() => new ScriptRegistry(f.file)).toThrow();
  });
  it('does not inherit Agent/provider credentials or Node preload options into workers', () => {
    vi.stubEnv('AGENT_TOKEN','secret'); vi.stubEnv('MYSQL_PASSWORD','secret'); vi.stubEnv('NODE_OPTIONS','--require malicious');
    expect(workerEnvironment()).not.toHaveProperty('AGENT_TOKEN');
    expect(workerEnvironment()).not.toHaveProperty('MYSQL_PASSWORD');
    expect(workerEnvironment()).not.toHaveProperty('NODE_OPTIONS');
    expect(sanitize('api_key=secret123')).not.toContain('secret123');
  });
  it('compares creation time and executable and walks descendant trees', () => {
    const f = fixture(); const child = { ...f.identity,pid: 20,parentPid: f.identity.pid };
    const grandchild = { ...f.identity,pid: 30,parentPid: 20 };
    expect(sameProcess(f.identity,{ ...f.identity,createdAt: 'different' })).toBe(false);
    expect(descendants(f.identity,[grandchild,f.identity,child])).toEqual([grandchild,child]);
  });
});
