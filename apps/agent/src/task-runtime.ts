import path from 'node:path';
import { ExecutionLedger } from './ledger.js';
import { WorkerLogs } from './logs.js';
import { ScriptRegistry } from './script-registry.js';
import { ScriptSupervisor } from './supervisor.js';
import { CodexAnalysis } from './analysis.js';
import type { ScriptTask, TaskEventPayload } from '@remote/protocol';

export class AgentTaskRuntime {
  readonly registry: ScriptRegistry;
  readonly ledger: ExecutionLedger;
  private readonly supervisor: ScriptSupervisor;
  private readonly analysis: CodexAnalysis;
  private readonly active = new Set<Promise<void>>();
  private closed = false;
  private stopped = false;
  private readonly leaseTimer: ReturnType<typeof setInterval>;
  constructor(directory: string, registryFile: string, secret: string, codexExecutable?: string) {
    this.registry = new ScriptRegistry(registryFile);
    this.ledger = new ExecutionLedger(path.join(directory,'agent.sqlite'));
    const secrets = Object.entries(process.env).filter(([key]) => /TOKEN|PASSWORD|SECRET|API_KEY/i.test(key)).map(([,value]) => value ?? '');
    const logs = new WorkerLogs(path.join(directory,'logs'),secrets);
    this.analysis = new CodexAnalysis(this.registry,this.ledger,logs,directory,secrets,codexExecutable);
    this.supervisor = new ScriptSupervisor(this.registry,this.ledger,logs,secret,undefined,undefined,undefined,task => this.analysis.run(task));
    this.leaseTimer = setInterval(() => {
      try {
        this.ledger.renew();
        this.supervisor.rotateLogs();
        if (!this.stopped) void this.supervisor.monitor().catch(() => { /* keep last verified identity; do not infer stopped */ });
      } catch { this.stop(); }
    },5000);
    this.leaseTimer.unref();
  }
  execute(task: ScriptTask): void {
    if (this.stopped) return;
    const work = this.supervisor.execute(task).catch(() => { /* ledger is fail-closed */ }).finally(() => {
      this.active.delete(work);
      if (this.stopped && !this.active.size) this.closeLedger();
    });
    this.active.add(work);
  }
  cancel(id: string,actor: string): void { if (!this.stopped) this.analysis.cancel(id,actor); }
  async reconcile(ids: string[]): Promise<void> { if (!this.stopped) { await this.analysis.recover(); await this.supervisor.reconcile(ids); } }
  events(): TaskEventPayload[] { return this.stopped ? [] : this.ledger.outbox(); }
  healthy(): boolean { return !this.stopped; }
  ack(id: string): void { if (!this.stopped) this.ledger.ack(id); }
  maintain(): void { if (!this.stopped) { this.ledger.renew(); this.supervisor.rotateLogs(); } }
  stop(): void {
    this.stopped = true;
    this.analysis.stop();
    if (!this.active.size) this.closeLedger();
  }
  private closeLedger(): void { if (!this.closed) { this.closed = true; clearInterval(this.leaseTimer); this.ledger.close(); } }
}
