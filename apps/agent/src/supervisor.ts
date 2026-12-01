import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync } from 'node:fs';
import { mutating, stopPlan, validApproval, type ScriptTask, type TaskResult } from '@remote/protocol';
import { ExecutionLedger, type ProcessIdentity } from './ledger.js';
import { ScriptRegistry } from './script-registry.js';
import { descendants, NativeProcessInspector, sameProcess, type ProcessInspector } from './processes.js';
import { WorkerLogs } from './logs.js';
import { probeHealth } from './health.js';
import { observeManagedProcess } from './process-observation.js';

const safeEnvKeys = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'LANG', 'LC_ALL', 'TZ']);
export function workerEnvironment(): NodeJS.ProcessEnv { return Object.fromEntries(Object.entries(process.env).filter(([key]) => safeEnvKeys.has(key.toUpperCase()))); }
export class ScriptSupervisor {
  private readonly active = new Set<string>();
  private monitoring = false;
  private readonly mutationProjects = new Set<string>();
  constructor(readonly registry: ScriptRegistry, readonly ledger: ExecutionLedger, readonly logs: WorkerLogs,
    private readonly secret: string, private readonly inspector: ProcessInspector = new NativeProcessInspector(),
    private readonly launch: typeof spawn = spawn,
    private readonly healthProbe: (url: string) => Promise<boolean> = probeHealth,
    private readonly analyze?: (task: ScriptTask) => Promise<TaskResult>,
  ) {}
  async execute(task: ScriptTask): Promise<void> {
    if (this.ledger.get(task.id)) { this.ledger.replay(task.id); return; }
    if (Date.parse(task.expiresAt) <= Date.now()) { this.ledger.reject(task, { code: 'EXPIRED' }); return; }
    if (Date.parse(task.expiresAt) > Date.now()+(['code','verify','service-test','discard','script-run','apply','rollback'].includes(task.payload.action)?660_000:180_000)) { this.ledger.reject(task, { code: 'POLICY_DENIED' }); return; }
    if (task.payload.configRevision !== this.registry.snapshot.configRevision) { this.ledger.reject(task, { code: 'CONFIG_CHANGED' }); return; }
    if (!this.registry.get(task.payload.projectId, task.payload.scriptId) || !validApproval(task, this.secret)) {
      this.ledger.reject(task, { code: 'POLICY_DENIED' }); return;
    }
    if (mutating(task.payload.action) && !this.registry.project(task.payload.projectId)?.takeoverConfirmed) { this.ledger.reject(task,{ code: 'TAKEOVER_REQUIRED' }); return; }
    const plan = ['stop','restart'].includes(task.payload.action) ? stopPlan(this.registry.snapshot,task.payload.projectId,task.payload.scriptId) : [task.payload.scriptId];
    if (['stop','restart'].includes(task.payload.action) && JSON.stringify(task.payload.plan ?? [task.payload.scriptId]) !== JSON.stringify(plan)) {
      this.ledger.reject(task,{ code: 'POLICY_DENIED' }); return;
    }
    const key = `${task.payload.projectId}/${task.payload.scriptId}`;
    const exclusive=!['analyze','status','logs','script-plan'].includes(task.payload.action);
    if ((exclusive && this.active.has(key)) || (mutating(task.payload.action) && this.mutationProjects.has(task.payload.projectId))) { this.ledger.reject(task, { code: 'BUSY' }); return; }
    let accepted: ReturnType<ExecutionLedger['accept']>;
    try { accepted = this.ledger.accept(task); }
    catch { this.ledger.reject(task, { code: 'POLICY_DENIED' }); return; }
    if (accepted === 'duplicate') { this.ledger.replay(task.id); return; }
    if (accepted === 'busy') { this.ledger.reject(task, { code: 'BUSY' }); return; }
    if (exclusive) this.active.add(key);
    if (mutating(task.payload.action)) this.mutationProjects.add(task.payload.projectId);
    try {
      this.ledger.emit(task.id, 'running');
      let result: TaskResult;
      switch (task.payload.action) {
        case 'logs': result = { code: 'LOGS', text: this.logs.tail(key, task.payload.lines) }; break;
        case 'status': {
          result = await this.status(key);
          const script = this.registry.get(task.payload.projectId,task.payload.scriptId)!;
          let health = '';
          if (script.health) {
            try { health = `HTTP API: ${await this.ready(task.payload.projectId,task.payload.scriptId) ? 'ready' : 'not ready'} (kesiapan browser/login terpisah).`; }
            catch { health = 'HTTP API: unknown (HEALTH_INSPECTION_FAILED); status PID dilaporkan terpisah.'; }
          }
          result.text = [result.text,this.logs.progress(key,script.quietAfterSeconds),health].filter(Boolean).join('\n');
          break;
        }
        case 'start': result = await this.start(task, key); break;
        case 'script-plan': case 'script-run': case 'apply': case 'rollback': case 'plan': case 'code': case 'verify': case 'discard': case 'service-test': case 'analyze': result = this.analyze ? await this.analyze(task) : { code: 'POLICY_DENIED' }; break;
        case 'stop': result = await this.stopAll(task,plan); break;
        case 'restart': {
          const stopped = await this.stopAll(task,plan);
          if (stopped.processStatus !== 'stopped') result = stopped;
          else if (!validApproval(task,this.secret) || Date.parse(task.expiresAt) <= Date.now()) result = { code: 'EXPIRED',processStatus: 'stopped' };
          else result = await this.start(task,key);
          break;
        }
      }
      const unknown = result.processStatus === 'unknown';
      const failed = ['SCRIPT_FAILED', 'EXECUTION_FAILED', 'POLICY_DENIED', 'EXPIRED', 'CONFIG_CHANGED','PORT_IN_USE','API_NOT_READY','DEPENDENCY_NOT_READY','TAKEOVER_REQUIRED','ANALYSIS_FAILED','ANALYSIS_TIMEOUT','ANALYSIS_INTERRUPTED','WORKFLOW_FAILED','SCRIPT_RUN_FAILED','BUSY'].includes(result.code);
      this.ledger.emit(task.id, ['ANALYSIS_CANCELLED','SCRIPT_RUN_CANCELLED'].includes(result.code) ? 'cancelled' : unknown ? 'unknown' : failed ? 'failed' : 'completed', result);
    } catch {
      this.ledger.emit(task.id, 'unknown', { code: 'PROCESS_UNKNOWN', processStatus: 'unknown',text: 'Diagnostik: EXECUTION_OBSERVATION_FAILED. Operasi/pemeriksaan OS gagal; raw command dan credential tidak dikirim. Gunakan worker:inspect lokal.' });
    } finally { if (exclusive) this.active.delete(key); if (mutating(task.payload.action)) this.mutationProjects.delete(task.payload.projectId); }
  }
  private async stopAll(task: ScriptTask,plan: string[]): Promise<TaskResult> {
    let result: TaskResult = { code: 'NOT_RUNNING',processStatus: 'stopped' };
    for (const id of plan) {
      result = await this.stop(`${task.payload.projectId}/${id}`,task);
      if (result.processStatus !== 'stopped') return { ...result,text: `Urutan dihentikan pada ${id}; proses berikutnya tidak disentuh.` };
    }
    return result;
  }
  private async ready(projectId: string,scriptId: string): Promise<boolean> {
    const script = this.registry.get(projectId,scriptId);
    const managed = this.ledger.process(`${projectId}/${scriptId}`);
    if (!script || !managed?.identity || managed.status === 'stopped') return false;
    const list = await this.inspector.list();
    if (!list.some(value => sameProcess(value,managed.identity!))) return false;
    if (!script.health) return true;
    if (!this.inspector.listeningPids) return false;
    const pids = await this.inspector.listeningPids(script.health.port);
    const owned = [managed.identity,...descendants(managed.identity,list)].map(value => value.pid);
    return pids.length > 0 && pids.every(id => owned.includes(id)) && await this.healthProbe(script.health.url).catch(() => false);
  }
  private async status(key: string): Promise<TaskResult> {
    const managed = this.ledger.process(key);
    if (!managed || managed.status === 'stopped' || !managed.identity) return observeManagedProcess(managed,[]);
    try { return observeManagedProcess(managed,await this.inspector.list()); }
    catch { return { code: 'PROCESS_UNKNOWN',processStatus: 'unknown',text: 'Diagnostik: OS_INSPECTION_FAILED. Daftar proses Windows/OS tidak dapat dibaca; PID belum bisa diverifikasi.' }; }
  }
  private async start(task: ScriptTask, key: string): Promise<TaskResult> {
    const script = this.registry.get(task.payload.projectId, task.payload.scriptId)!;
    for (const dependency of script.dependsOn) if (!await this.ready(task.payload.projectId,dependency)) return { code: 'DEPENDENCY_NOT_READY' };
    const previous = await this.status(key);
    const configurationHash = this.registry.fingerprint(task.payload.projectId,task.payload.scriptId);
    if (previous.processStatus === 'running') return { ...previous,
      code: this.ledger.process(key)?.configurationHash !== configurationHash ? 'CONFIG_CHANGED' : script.health && !await this.ready(task.payload.projectId,task.payload.scriptId) ? 'API_NOT_READY' : 'ALREADY_RUNNING' };
    if (previous.processStatus === 'unknown') return previous;
    if (Date.parse(task.expiresAt) <= Date.now() || !validApproval(task, this.secret)) return { code: 'EXPIRED' };
    if (script.health && (!this.inspector.listeningPids || (await this.inspector.listeningPids(script.health.port)).length)) return { code: 'PORT_IN_USE' };
    // Persist uncertainty before side effects; a crash in the spawn gap blocks
    // another start rather than claiming exactly-once execution.
    this.ledger.saveProcess({ key, taskId: task.id, identity: null, children: [], status: 'unknown', configurationHash });
    const fd = this.logs.open(key);
    let child: ChildProcess;
    try {
      child = this.launch(script.executable, script.args, { cwd: script.workingDirectory,
        shell: false, windowsHide: true, detached: true, stdio: ['ignore', fd, fd], env: workerEnvironment() });
      await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    } catch {
      this.ledger.saveProcess({ key, taskId: task.id, identity: null, children: [], status: 'stopped' });
      return { code: 'EXECUTION_FAILED', processStatus: 'stopped' };
    } finally { closeSync(fd); }
    child.unref();
    for (let attempt = 0; attempt < 10; attempt++) {
      const list = await this.inspector.list();
      const identity = list.find(value => value.pid === child.pid);
      if (identity && this.sameExecutable(identity, script.executable)) {
        this.ledger.saveProcess({ key, taskId: task.id, identity, children: descendants(identity, list), status: 'running', configurationHash });
        if (script.health) {
          const deadline = Math.min(Date.now()+script.health.startupTimeoutMs,Date.parse(task.expiresAt));
          while (Date.now() < deadline) {
            if (await this.ready(task.payload.projectId,task.payload.scriptId)) return { code: 'STARTED',processStatus: 'running',pid: identity.pid };
            await new Promise(resolve => setTimeout(resolve,500));
          }
          return { code: 'API_NOT_READY',processStatus: 'running',pid: identity.pid };
        }
        return { code: 'STARTED', processStatus: 'running', pid: identity.pid };
      }
      if (child.exitCode !== null) {
        this.ledger.saveProcess({ key, taskId: task.id, identity: null, children: [], status: 'stopped' });
        return { code: child.exitCode === 0 ? 'EXITED' : 'SCRIPT_FAILED', processStatus: 'stopped', exitCode: child.exitCode };
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    return { code: 'START_UNCERTAIN', processStatus: 'unknown' };
  }
  private sameExecutable(identity: ProcessIdentity, executable: string): boolean {
    return process.platform === 'win32' ? identity.executable.toLowerCase() === executable.toLowerCase() : identity.executable === executable;
  }
  private async stop(key: string, task: ScriptTask): Promise<TaskResult> {
    const process = this.ledger.process(key);
    if (!process || process.status === 'stopped') {
      const [projectId,scriptId] = key.split('/'); const health = this.registry.get(projectId!,scriptId!)?.health;
      if (health && (!this.inspector.listeningPids || (await this.inspector.listeningPids(health.port)).length)) return { code: 'PORT_IN_USE' };
      return { code: 'NOT_RUNNING', processStatus: 'stopped' };
    }
    if (!process.identity) return { code: 'PROCESS_UNKNOWN', processStatus: 'unknown' };
    const list = await this.inspector.list();
    if (!list.some(value => sameProcess(value, process.identity!))) return { code: 'PROCESS_UNKNOWN', processStatus: 'unknown' };
    const children = descendants(process.identity, list);
    if (Date.parse(task.expiresAt) <= Date.now() || !validApproval(task, this.secret)) return { code: 'EXPIRED' };
    this.ledger.saveProcess({ ...process, children, status: 'unknown' });
    await this.inspector.stopTree(process.identity, children);
    this.ledger.saveProcess({ ...process, children: [], status: 'stopped' });
    return { code: 'STOPPED', processStatus: 'stopped' };
  }
  async reconcile(ids: string[]): Promise<void> {
    for (const id of ids) {
      const task = this.ledger.get(id);
      if (!task || this.active.has(`${task.task.payload.projectId}/${task.task.payload.scriptId}`)) continue;
      if (task.status !== 'unknown') { this.ledger.replay(id); continue; }
      if (['analyze','plan','code','script-plan','verify','service-test','discard','script-run','apply','rollback'].includes(task.task.payload.action)) continue; // Analysis runner owns interruption reconciliation.
      const key = `${task.task.payload.projectId}/${task.task.payload.scriptId}`;
      const managed = this.ledger.process(key);
      if (task.task.payload.action === 'logs') {
        this.ledger.emit(id,'completed',{ code: 'LOGS',text: this.logs.tail(key,task.task.payload.lines) }); continue;
      }
      const observed = await this.status(key).catch((): TaskResult => ({ code: 'PROCESS_UNKNOWN', processStatus: 'unknown' }));
      if (task.task.payload.action === 'status') this.ledger.emit(id,observed.processStatus === 'unknown' ? 'unknown' : 'completed',observed);
      else if (['start','restart'].includes(task.task.payload.action) && observed.processStatus === 'running' && (task.task.payload.action === 'start' || managed?.taskId === id)) this.ledger.emit(id, 'completed', { ...observed, code: 'STARTED' });
      else if (task.task.payload.action === 'stop' && this.ledger.process(key)?.status === 'stopped') this.ledger.emit(id, 'completed', { code: 'STOPPED', processStatus: 'stopped' });
      else if (!managed) this.ledger.emit(id,'failed',{ code: 'EXECUTION_FAILED',processStatus: 'stopped' });
      else this.ledger.emit(id, 'unknown', { code: 'PROCESS_UNKNOWN', processStatus: 'unknown',...(observed.text ? { text: observed.text } : {}) });
    }
  }
  rotateLogs(): void { for (const project of this.registry.snapshot.projects) for (const script of project.scripts) this.logs.rotate(`${project.id}/${script.id}`); }
  async monitor(): Promise<void> {
    if (this.monitoring) return;
    this.monitoring = true;
    try {
      const managed = this.ledger.processes().filter(value => value.status === 'running' && value.identity);
      if (!managed.length) return;
      const list = await this.inspector.list();
      for (const previous of managed) {
        const current = this.ledger.process(previous.key);
        if (!current || current.status !== 'running' || current.taskId !== previous.taskId) continue;
        const alive = list.some(value => sameProcess(value,previous.identity!));
        this.ledger.saveProcess({ ...current,status: alive ? 'running' : 'unknown',
          children: alive ? descendants(previous.identity!,list) : current.children });
      }
    } finally { this.monitoring = false; }
  }
}
