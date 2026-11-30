import { randomUUID } from 'node:crypto';
import type { CodexUsage, UsageError, UsageResult } from '@remote/protocol';
import type { AgentRegistry } from './agents.js';

export interface UsageView {
  agentId: string;
  usage?: CodexUsage;
  cached: boolean;
  error?: UsageError;
}
type Pending = {
  agentId: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: UsageView) => void;
};
export class UsageService {
  private readonly cache = new Map<string, CodexUsage>();
  private readonly pending = new Map<string, Pending>();
  private readonly inFlight = new Map<string, Promise<UsageView>>();
  private readonly blocked=new Set<string>();private readonly generations=new Map<string,string>();
  constructor(
    private readonly registry: AgentRegistry,
    private readonly send: (agentId: string, message: object) => boolean,
    private readonly timeoutMs = 20_000,
    private readonly cacheMs = 30_000,
  ) {}

  async read(agentId: string): Promise<UsageView> {
    if(this.blocked.has(agentId))return {agentId,cached:false,error:'UNAVAILABLE'};
    const agent = this.registry.list().find(value => value.id === agentId);
    if (!agent?.online) return this.fallback(agentId, 'OFFLINE');
    if (!agent.capabilities?.includes('codex.usage')) return this.fallback(agentId, 'UNSUPPORTED');
    const cached = this.cache.get(agentId);
    if (cached && Date.now() - Date.parse(cached.fetchedAt) < this.cacheMs) return { agentId, usage: cached, cached: true };
    const current = this.inFlight.get(agentId);
    if (current) return current;
    const requestId = randomUUID();
    const promise = new Promise<UsageView>(resolve => {
      const timer = setTimeout(() => this.finish(requestId, this.fallback(agentId, 'TIMEOUT')), this.timeoutMs);
      this.pending.set(requestId, { agentId, resolve, timer });
    });
    this.inFlight.set(agentId, promise);
    const sent = this.send(agentId, {
      version: 1, messageId: randomUUID(), agentId, timestamp: new Date().toISOString(),
      type: 'codex.usage.request', expiresAt: new Date(Date.now() + this.timeoutMs).toISOString(),
      payload: { requestId },
    });
    if (!sent) this.finish(requestId, this.fallback(agentId, 'OFFLINE'));
    return promise;
  }

  accept(agentId: string, requestId: string, result: UsageResult): void {
    const pending = this.pending.get(requestId);
    if (!pending || pending.agentId !== agentId) return;
    if (result.ok) {
      const age = Date.now() - Date.parse(result.usage.fetchedAt);
      if (age < -5_000 || age > 60_000) { this.finish(requestId, this.fallback(agentId, 'INVALID_RESPONSE')); return; }
      this.cache.set(agentId, result.usage);
      this.finish(requestId, { agentId, usage: result.usage, cached: false });
    } else this.finish(requestId, this.fallback(agentId, result.code));
  }

  disconnect(agentId: string): void {
    for (const [id, pending] of this.pending) {
      if (pending.agentId === agentId) this.finish(id, this.fallback(agentId, 'OFFLINE'));
    }
  }
  authGate(agentId:string,blocked:boolean,generation?:string):void{
    if(blocked||generation&&this.generations.get(agentId)!==generation){this.cache.delete(agentId);for(const [id,pending]of this.pending)if(pending.agentId===agentId)this.finish(id,{agentId,cached:false,error:'UNAVAILABLE'});}
    if(generation)this.generations.set(agentId,generation);if(blocked)this.blocked.add(agentId);else this.blocked.delete(agentId);
  }

  close(): void {
    for (const [id, pending] of this.pending) this.finish(id, this.fallback(pending.agentId, 'OFFLINE'));
  }

  private fallback(agentId: string, error: UsageError): UsageView {
    const usage = this.cache.get(agentId);
    return { agentId, usage, cached: !!usage, error };
  }
  private finish(requestId: string, view: UsageView): void {
    const pending = this.pending.get(requestId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(requestId);
    this.inFlight.delete(pending.agentId);
    pending.resolve(view);
  }
}
