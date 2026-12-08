import path from 'node:path';
import{inspectProject}from'./inspection.js';
import type{InspectionRequest,InspectionResult}from'@remote/protocol';
import { ScriptExecution } from './script-execution.js';
import { CodeWorkflow } from './code-workflow.js';
import { CredentialVault } from './credential-vault.js';
import { testService } from './service-testing.js';
import { ExecutionLedger } from './ledger.js';
import { WorkerLogs } from './logs.js';
import { ScriptRegistry } from './script-registry.js';
import { ScriptSupervisor } from './supervisor.js';
import { CodexAnalysis } from './analysis.js';
import type { ScriptTask, TaskEventPayload, RegistryChange, RegistryChangeResult, ScriptTelemetry } from '@remote/protocol';
import { NativeProcessInspector } from './processes.js';
import { observeManagedProcess } from './process-observation.js';
import { CodexAuthCoordinator } from './codex-auth.js';

export class AgentTaskRuntime {
  private readonly knownSecrets:string[];
  remoteBusy?:()=>boolean;
  readonly registry: ScriptRegistry;
  readonly ledger: ExecutionLedger;
  readonly auth?:CodexAuthCoordinator;
  readonly vault:CredentialVault;
  private readonly privacyReady:Promise<boolean>;
  private readonly scripts:ScriptExecution;
  private readonly workflow:CodeWorkflow;
  private readonly supervisor: ScriptSupervisor;
  private readonly analysis: CodexAnalysis;
  private readonly active = new Set<Promise<void>>();
  private closed = false;
  private stopped = false;
  private authStopping=false;
  private readonly leaseTimer: ReturnType<typeof setInterval>;
  constructor(directory: string, registryFile: string, secret: string, codexExecutable?: string,authOptions?:{enabled:boolean;agentId?:string;quiesceUsage:()=>Promise<boolean>;codingEnabled?:boolean;testingEnabled?:boolean;oneShotEnabled?:boolean}) {
    this.registry = new ScriptRegistry(registryFile);
    this.ledger = new ExecutionLedger(path.join(directory,'agent.sqlite'));
    const secrets = Object.entries(process.env).filter(([key]) => /TOKEN|PASSWORD|SECRET|API_KEY/i.test(key)).map(([,value]) => value ?? '');
    this.knownSecrets=secrets;
    const logs = new WorkerLogs(path.join(directory,'logs'),secrets);
    this.analysis = new CodexAnalysis(this.registry,this.ledger,logs,directory,secrets,codexExecutable,undefined,undefined,()=>this.auth?{generation:this.auth.state().generation,credentialStore:this.auth.credentialStore}:undefined);
    if(authOptions?.enabled)this.auth=new CodexAuthCoordinator(this.ledger,secret,{executable:codexExecutable,agentId:authOptions.agentId,quiesceUsage:authOptions.quiesceUsage});
    this.vault=new CredentialVault(directory,cookie=>{const values=[cookie,...cookie.split(';').map(part=>part.slice(part.indexOf('=')+1).trim())];for(const value of values.filter(value=>value.length>=6)){for(const variant of [value,encodeURIComponent(value),Buffer.from(value).toString('base64')])if(!secrets.includes(variant))secrets.push(variant);}});this.privacyReady=this.vault.primeSecrets().then(()=>true,()=>false);this.workflow=new CodeWorkflow(this.registry,this.ledger,this.analysis,directory,secret,codexExecutable,undefined,secrets);
    this.scripts=new ScriptExecution(this.registry,this.ledger,this.analysis,directory,secret,secrets);
    this.supervisor = new ScriptSupervisor(this.registry,this.ledger,logs,secret,undefined,undefined,undefined,task => ['script-plan','script-run'].includes(task.payload.action)?authOptions?.oneShotEnabled?(task.payload.action==='script-plan'?this.scripts.plan(task):this.scripts.run(task)):Promise.resolve({code:'POLICY_DENIED'}):task.payload.action==='analyze'?this.analysis.run(task):task.payload.action==='service-test'?(authOptions?.testingEnabled?testService(task,this.registry,this.vault):Promise.resolve({code:'POLICY_DENIED'})):authOptions?.codingEnabled?this.workflow.run(task):Promise.resolve({code:'POLICY_DENIED'}));
    this.leaseTimer = setInterval(() => {
      try {
        this.ledger.renew();
        this.supervisor.rotateLogs();
        if (!this.stopped) void this.supervisor.monitor().catch(() => { /* keep last verified identity; do not infer stopped */ });
      } catch { this.stop(); }
    },5000);
    this.leaseTimer.unref();
  }
  async inspect(request:InspectionRequest):Promise<InspectionResult>{if(this.stopped||!await this.privacyReady)return{id:request.id,projectId:request.projectId,ok:false,code:'DENIED',text:'Storage/redaksi belum siap.'};return inspectProject(this.registry,request,this.knownSecrets);}
  execute(task: ScriptTask): void {
    if (this.stopped) return;
    if(['analyze','plan','code','script-plan'].includes(task.payload.action)&&(this.auth?.blocksAnalysis()||this.remoteBusy?.())){
      if(this.ledger.get(task.id))this.ledger.replay(task.id);else this.ledger.reject(task,{code:'BUSY',text:'Codex sedang login/belum terverifikasi. Periksa modul Akun Codex; API dan PHP tetap tersedia.'});return;
    }
    const work = (async()=>{if(['analyze','plan','code','logs','script-plan','script-run'].includes(task.payload.action)&&!await this.privacyReady){this.ledger.reject(task,{code:'POLICY_DENIED',text:'Vault/redaksi credential belum siap. Periksa storage privat Agent sebelum membaca log atau menjalankan investigasi.'});return;}await this.supervisor.execute(task);})().catch(() => { /* ledger is fail-closed */ }).finally(() => {
      this.active.delete(work);
      if (this.stopped && !this.active.size&&!this.authStopping) this.closeLedger();
    });
    this.active.add(work);
  }
  cancel(id: string,actor: string): void { if (!this.stopped) {this.analysis.cancel(id,actor);this.scripts.cancel(id,actor);} }
  change(change: RegistryChange): RegistryChangeResult {
    if (this.stopped) return { id: change.id,status: 'rejected',code: 'DISABLED',configRevision: this.registry.snapshot.configRevision };
    const previous = this.ledger.registryResult(change.id); if (previous) return previous;
    const result = this.registry.lastChangeId() === change.id ? { id: change.id,status: 'applied' as const,code: 'APPLIED' as const,configRevision: this.registry.snapshot.configRevision }
      : this.active.size || this.remoteBusy?.() || this.ledger.unsettled() ? { id: change.id,status: 'rejected' as const,code: 'BUSY' as const,configRevision: this.registry.snapshot.configRevision }
      : this.registry.apply(change,key => !this.ledger.process(key) || this.ledger.process(key)?.status === 'stopped');
    this.ledger.registryResult(change.id,result); return result;
  }
  async telemetry(): Promise<ScriptTelemetry> {
    const revision = this.registry.snapshot.configRevision; const inspector = new NativeProcessInspector();
    let list: Awaited<ReturnType<NativeProcessInspector['list']>> = []; let failed = false;
    try { list = await inspector.list(); } catch { failed = true; }
    if (this.stopped) return { configRevision: revision,observedAt: new Date().toISOString(),scripts: [] };
    return { configRevision: revision,observedAt: new Date().toISOString(),scripts: this.registry.snapshot.projects.flatMap(project => project.scripts.map(script => ({
      projectId: project.id,scriptId: script.id,result: failed ? { code: 'PROCESS_UNKNOWN' as const,processStatus: 'unknown' as const } : observeManagedProcess(this.ledger.process(`${project.id}/${script.id}`),list),
    }))) };
  }
  async reconcile(ids: string[]): Promise<void> { if (!this.stopped) { await this.analysis.recover(); await this.supervisor.reconcile(ids); } }
  events(): TaskEventPayload[] { return this.stopped ? [] : this.ledger.outbox(); }
  healthy(): boolean { return !this.stopped; }
  ack(id: string): void { if (!this.stopped) this.ledger.ack(id); }
  maintain(): void { if (!this.stopped) { this.ledger.renew(); this.supervisor.rotateLogs(); } }
  stop(): void {
    if(this.stopped)return;
    this.stopped = true;
    this.analysis.stop();this.scripts.stop();
    if(this.auth){this.authStopping=true;void this.auth.stop().catch(()=>{}).finally(()=>{this.authStopping=false;if(!this.active.size)this.closeLedger();});}
    if (!this.active.size&&!this.authStopping) this.closeLedger();
  }
  private closeLedger(): void { if (!this.closed) { this.closed = true; clearInterval(this.leaseTimer); this.ledger.close(); } }
}
