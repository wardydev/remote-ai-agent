import { randomUUID } from 'node:crypto';
import { registryChangeSchema, type RegistryChange, type RegistryChangeResult, type ScriptTelemetry } from '@remote/protocol';
import type { AgentRegistry } from './agents.js';
import type { TaskStore } from './task-store.js';
export class RegistryManagement {
  private busy = false;
  private closed = false;
  constructor(readonly store: TaskStore,private readonly agents: AgentRegistry,readonly agentId: string,readonly actorId: string,
    private readonly send: (id: string,message: object) => boolean) {}
  available(): boolean { return !!this.agents.list().find(agent => agent.id === this.agentId && agent.online && agent.capabilities?.includes('registry.write')); }
  async request(input: unknown) {
    if (this.closed || !this.available()) throw new Error('AGENT_REGISTRY_UNAVAILABLE');
    const request = registryChangeSchema.parse(input);
    if (request.actorId !== this.actorId || !this.store.createRegistryChange) throw new Error('UNAUTHORIZED');
    return this.store.createRegistryChange(this.agentId,request);
  }
  async result(result: RegistryChangeResult): Promise<void> { await this.store.registryResult?.(this.agentId,result); }
  async tick(): Promise<void> {
    if (this.closed || this.busy || !this.available()) return;
    this.busy = true;
    try {
      const pending = (await this.store.registryChanges?.(this.agentId,this.actorId) ?? []).find(value => value.status === 'pending');
      if (pending) this.send(this.agentId,{ version: 1,messageId: randomUUID(),agentId: this.agentId,timestamp: new Date().toISOString(),type: 'registry.change',payload: pending.request });
    } finally { this.busy = false; }
  }
  async close(): Promise<void> { this.closed = true; while (this.busy) await new Promise(resolve => setTimeout(resolve,20)); }
}
export class TelemetryCache {
  private revision = '';
  private values = new Map<string,{ observedAt: string; receivedAt: number; result: ScriptTelemetry['scripts'][number]['result'] }>();
  accept(report: ScriptTelemetry): void {
    if (Math.abs(Date.now()-Date.parse(report.observedAt)) > 60_000) return;
    if (this.revision !== report.configRevision) { this.values.clear(); this.revision = report.configRevision; }
    for (const item of report.scripts) {
      if (this.values.size >= 128 && !this.values.has(item.projectId+'/'+item.scriptId)) continue;
      this.values.set(item.projectId+'/'+item.scriptId,{ observedAt: report.observedAt,receivedAt: Date.now(),result: item.result });
    }
  }
  snapshot(revision: string,online: boolean) {
    return this.revision === revision ? [...this.values].map(([key,value]) => ({ key,...value,stale: !online || Date.now()-value.receivedAt > 30_000 })) : [];
  }
}
