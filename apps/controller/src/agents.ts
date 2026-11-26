import { OFFLINE_MS, type SystemMetrics } from '@remote/protocol';

export interface AgentSnapshot {
  id: string;
  connected: boolean;
  lastSeenAt: number;
  metrics: SystemMetrics;
  capabilities?: string[];
}

// Phase 0 presence only: observed state is refreshed by the next registration.
// Durable task state will be implemented separately before enabling mutations.
export class AgentRegistry {
  private readonly agents = new Map<string, AgentSnapshot>();

  observe(id: string, metrics: SystemMetrics, now = Date.now()): void {
    this.agents.set(id, { id, connected: true, lastSeenAt: now, metrics,
      capabilities: this.agents.get(id)?.capabilities ?? [] });
  }

  disconnect(id: string): void {
    const agent = this.agents.get(id);
    if (agent) agent.connected = false;
  }

  setCapabilities(id: string, capabilities: string[]): void {
    const agent = this.agents.get(id);
    if (agent) agent.capabilities = [...capabilities];
  }

  list(now = Date.now()): Array<AgentSnapshot & { online: boolean }> {
    return [...this.agents.values()].map(agent => ({
      ...agent, metrics: { ...agent.metrics }, capabilities: [...(agent.capabilities ?? [])],
      online: agent.connected && now - agent.lastSeenAt < OFFLINE_MS,
    }));
  }
}
