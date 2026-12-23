import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { mutating, terminalStatuses,authTerminal,codexAuthStateSchema,codexAuthProgressSchema, type ScriptTask, type TaskEventPayload, type TaskResult,type CodexAuthState,type CodexAuthProgress } from '@remote/protocol';
export interface LocalAuthOperation {progress:CodexAuthProgress;identity:ProcessIdentity|null;ack:number}

export interface ProcessIdentity { pid: number; createdAt: string; executable: string; parentPid: number }
export interface ManagedProcess { key: string; taskId: string; identity: ProcessIdentity | null; children: ProcessIdentity[]; status: 'running' | 'stopped' | 'unknown'; configurationHash?: string }
export interface LedgerTask { task: ScriptTask; status: TaskEventPayload['status']; sequence: number; result?: TaskResult }
export class ExecutionLedger {
  private readonly db: DatabaseSync;
  private readonly owner = randomUUID();
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    if (file !== ':memory:' && process.platform !== 'win32') chmodSync(file,0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS execution_ledger(id TEXT PRIMARY KEY, script_key TEXT NOT NULL, action TEXT NOT NULL, task TEXT NOT NULL, status TEXT NOT NULL, sequence INTEGER NOT NULL DEFAULT 0, result TEXT);
      CREATE TABLE IF NOT EXISTS managed_processes(script_key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS event_outbox(event_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS used_approvals(id TEXT PRIMARY KEY, task_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runtime_owner(id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS local_audit(id TEXT PRIMARY KEY, script_key TEXT NOT NULL, action TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS analysis_jobs(task_id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS analysis_context(context_key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workflow_records(id TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS registry_changes(id TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS codex_auth_state(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS codex_auth_operations(id TEXT PRIMARY KEY,value TEXT NOT NULL);
      INSERT OR IGNORE INTO schema_migrations VALUES(1);`);
    try { this.transaction(() => {
      const version = this.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number };
      if (version.version > 7) throw new Error('Ledger schema is newer than this Agent');
      const previous = this.db.prepare('SELECT expires_at FROM runtime_owner WHERE id=1').get() as { expires_at: number } | undefined;
      if (previous && previous.expires_at > Date.now()) throw new Error('Another Agent owns this ledger; wait for lease expiry');
      this.db.prepare('INSERT OR REPLACE INTO runtime_owner VALUES(1,?,?)').run(this.owner, Date.now() + 30_000);
      this.db.exec('INSERT OR IGNORE INTO schema_migrations VALUES(2)');
      this.db.exec('INSERT OR IGNORE INTO schema_migrations VALUES(3)');
      this.db.exec('INSERT OR IGNORE INTO schema_migrations VALUES(4)');
      this.db.exec('INSERT OR IGNORE INTO schema_migrations VALUES(5)');
      this.db.exec('INSERT OR IGNORE INTO schema_migrations VALUES(6)');
      this.db.exec('INSERT OR IGNORE INTO schema_migrations VALUES(7)');
      this.db.exec("UPDATE execution_ledger SET status='unknown' WHERE status IN ('accepted','running')");
    }); } catch (error) { this.db.close(); throw error; }
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  workflow(id:string,value?:unknown):any {
    if(value!==undefined){this.assertOwner();this.db.prepare('INSERT OR REPLACE INTO workflow_records VALUES(?,?)').run(id,JSON.stringify(value));}
    const row=this.db.prepare('SELECT value FROM workflow_records WHERE id=?').get(id) as {value:string}|undefined;return row?JSON.parse(row.value):undefined;
  }
  deleteWorkflow(id:string):void{this.assertOwner();this.db.prepare('DELETE FROM workflow_records WHERE id=?').run(id);}
  renew(): void {
    const result = this.db.prepare('UPDATE runtime_owner SET expires_at=? WHERE id=1 AND owner=?').run(Date.now() + 30_000, this.owner);
    if (result.changes !== 1) throw new Error('Agent ledger ownership lost');
  }
  private assertOwner(): void {
    const row = this.db.prepare('SELECT owner,expires_at FROM runtime_owner WHERE id=1').get() as { owner: string; expires_at: number } | undefined;
    if (!row || row.owner !== this.owner || row.expires_at <= Date.now()) throw new Error('Agent ledger ownership lost');
  }
  get(id: string): LedgerTask | undefined {
    const row = this.db.prepare('SELECT task,status,sequence,result FROM execution_ledger WHERE id=?').get(id) as { task: string; status: LedgerTask['status']; sequence: number; result: string | null } | undefined;
    return row ? { task: JSON.parse(row.task), status: row.status, sequence: row.sequence, result: row.result ? JSON.parse(row.result) : undefined } : undefined;
  }
  accept(task: ScriptTask): 'accepted' | 'duplicate' | 'busy' {
    return this.transaction(() => {
      this.assertOwner();
      if (this.get(task.id)) return 'duplicate';
      const key = `${task.payload.projectId}/${task.payload.scriptId}`;
      if (mutating(task.payload.action)) {
        const prefix = task.payload.projectId+'/';
        const active = this.db.prepare("SELECT id FROM execution_ledger WHERE substr(script_key,1,?)=? AND action IN ('start','stop','restart','code','verify','service-test','discard','script-run','apply','rollback') AND status IN ('accepted','running','unknown') LIMIT 1").get(prefix.length,prefix);
        if (active) return 'busy';
      }
      if (task.approval) this.db.prepare('INSERT INTO used_approvals VALUES(?,?)').run(task.approval.id, task.id);
      this.db.prepare('INSERT INTO execution_ledger(id,script_key,action,task,status) VALUES(?,?,?,?,?)').run(task.id, key, task.payload.action, JSON.stringify(task), 'accepted');
      this.emitInside(task.id, 'accepted');
      return 'accepted';
    });
  }
  reject(task: ScriptTask, result: TaskResult): void {
    this.transaction(() => {
      this.assertOwner();
      if (this.get(task.id)) return;
      this.db.prepare('INSERT INTO execution_ledger(id,script_key,action,task,status) VALUES(?,?,?,?,?)').run(task.id,
        `${task.payload.projectId}/${task.payload.scriptId}`, task.payload.action, JSON.stringify(task), 'accepted');
      this.emitInside(task.id, 'failed', result);
    });
  }
  private emitInside(id: string, status: LedgerTask['status'], result?: TaskResult): TaskEventPayload {
    this.assertOwner();
    const current = this.get(id);
    if (!current) throw new Error('Unknown task');
    const payload: TaskEventPayload = { taskId: id, eventId: randomUUID(), sequence: current.sequence + 1, status, observedAt: new Date().toISOString(), ...(result ? { result } : {}) };
    this.db.prepare('UPDATE execution_ledger SET status=?,sequence=?,result=? WHERE id=?').run(status, payload.sequence, result ? JSON.stringify(result) : null, id);
    this.db.prepare('INSERT INTO event_outbox VALUES(?,?)').run(payload.eventId, JSON.stringify(payload));
    return payload;
  }
  emit(id: string, status: LedgerTask['status'], result?: TaskResult): void {
    this.transaction(() => {
      const previous = this.get(id);
      if (!previous || terminalStatuses.includes(previous.status)) return;
      this.emitInside(id, status, result);
    });
  }
  replay(id: string): void {
    this.transaction(() => {
      const value = this.get(id);
      if (value) this.emitInside(id, value.status, value.result);
    });
  }
  outbox(): TaskEventPayload[] { return (this.db.prepare('SELECT payload FROM event_outbox ORDER BY rowid LIMIT 50').all() as Array<{ payload: string }>).map(row => JSON.parse(row.payload)); }
  ack(eventId: string): void { this.assertOwner(); this.db.prepare('DELETE FROM event_outbox WHERE event_id=?').run(eventId); }
  process(key: string): ManagedProcess | undefined {
    const row = this.db.prepare('SELECT value FROM managed_processes WHERE script_key=?').get(key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  saveProcess(value: ManagedProcess): void {
    this.assertOwner();
    this.db.prepare('INSERT OR REPLACE INTO managed_processes VALUES(?,?)').run(value.key, JSON.stringify(value));
  }
  processes(): ManagedProcess[] { return (this.db.prepare('SELECT value FROM managed_processes').all() as Array<{ value: string }>).map(row => JSON.parse(row.value)); }
  // Local operator recovery only. Not exposed in the network protocol.
  resolveStopped(key: string): void {
    this.transaction(() => {
      this.assertOwner();
      if(this.db.prepare("SELECT id FROM execution_ledger WHERE script_key=? AND action='script-run' AND status='unknown' LIMIT 1").get(key))throw new Error('USE_WORKFLOW_RECOVERY');
      const previous = this.process(key);
      if (previous) this.saveProcess({ ...previous,identity: null,children: [],status: 'stopped' });
      const rows = this.db.prepare("SELECT id FROM execution_ledger WHERE script_key=? AND status='unknown'").all(key) as Array<{ id: string }>;
      for (const row of rows) {
        this.clearAnalysisJob(row.id);
        this.emitInside(row.id,'failed',{ code: 'EXECUTION_FAILED',processStatus: 'stopped',text: 'Resolved locally after operator confirmed the entire process tree was stopped.' });
      }
      this.db.prepare('INSERT INTO local_audit VALUES(?,?,?,?)').run(randomUUID(),key,'operator_confirmed_tree_stopped',Date.now());
    });
  }
  resolveWorkflow(id:string):void {
    this.transaction(()=>{this.assertOwner();const row=this.get(id);if(!row||row.status!=='unknown'||!['script-plan','plan','code','verify','service-test','discard','script-run','apply','rollback'].includes(row.task.payload.action))throw new Error('NOT_UNKNOWN_WORKFLOW');
      this.clearAnalysisJob(id);this.emitInside(id,'failed',{code:'WORKFLOW_FAILED',text:'Ditutup oleh operator lokal setelah meninjau hasil/dampak dan memastikan helper terkait berhenti. Tidak ada retry atau rollback otomatis.'});
      this.db.prepare('INSERT INTO local_audit VALUES(?,?,?,?)').run(randomUUID(),row.task.payload.projectId+'/'+row.task.payload.scriptId,'workflow_outcome_reviewed',Date.now());});
  }
  unfinished(): LedgerTask[] { return (this.db.prepare("SELECT id FROM execution_ledger WHERE status='unknown'").all() as Array<{ id: string }>).map(row => this.get(row.id)!); }
  unsettled(): boolean { return !!this.db.prepare("SELECT id FROM execution_ledger WHERE status IN ('accepted','running','unknown') LIMIT 1").get(); }
  registryResult(id: string,value?: import('@remote/protocol').RegistryChangeResult): import('@remote/protocol').RegistryChangeResult | undefined {
    this.assertOwner();
    if (value) this.db.prepare('INSERT OR REPLACE INTO registry_changes VALUES(?,?)').run(id,JSON.stringify(value));
    const row = this.db.prepare('SELECT value FROM registry_changes WHERE id=?').get(id) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  analysisJob(id: string, value?: { identity: ProcessIdentity | null; directory: string; children?:ProcessIdentity[] }): { identity: ProcessIdentity | null; directory: string; children?:ProcessIdentity[] } | undefined {
    this.assertOwner();
    if (value) this.db.prepare('INSERT OR REPLACE INTO analysis_jobs VALUES(?,?)').run(id,JSON.stringify(value));
    const row = this.db.prepare('SELECT value FROM analysis_jobs WHERE task_id=?').get(id) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  clearAnalysisJob(id: string): void { this.assertOwner(); this.db.prepare('DELETE FROM analysis_jobs WHERE task_id=?').run(id); }
  analysisContext(key: string, value?: string): string | undefined {
    this.assertOwner();
    if (value !== undefined) {
      if (value.length > 12000) throw new Error('Analysis context too large');
      this.db.prepare('INSERT OR REPLACE INTO analysis_context VALUES(?,?)').run(key,value);
    }
    const row = this.db.prepare('SELECT value FROM analysis_context WHERE context_key=?').get(key) as { value: string } | undefined;
    return row?.value;
  }
  hasAnalysis():boolean{return !!this.db.prepare("SELECT id FROM execution_ledger WHERE action IN ('analyze','plan','code','script-plan','verify') AND status IN ('accepted','running','unknown') LIMIT 1").get();}
  clearAnalysisContexts():void{this.assertOwner();this.db.exec('DELETE FROM analysis_context');}
  authState(value?:CodexAuthState):CodexAuthState|undefined{
    this.assertOwner();if(value)this.db.prepare('INSERT OR REPLACE INTO codex_auth_state VALUES(1,?)').run(JSON.stringify(codexAuthStateSchema.parse(value)));
    const row=this.db.prepare('SELECT value FROM codex_auth_state WHERE id=1').get() as {value:string}|undefined;return row?codexAuthStateSchema.parse(JSON.parse(row.value)):undefined;
  }
  authOperation(id:string,value?:LocalAuthOperation):LocalAuthOperation|undefined{
    this.assertOwner();if(value){codexAuthProgressSchema.parse(value.progress);this.db.prepare('INSERT OR REPLACE INTO codex_auth_operations VALUES(?,?)').run(id,JSON.stringify(value));}
    const row=this.db.prepare('SELECT value FROM codex_auth_operations WHERE id=?').get(id) as {value:string}|undefined;return row?JSON.parse(row.value):undefined;
  }
  authOperations():LocalAuthOperation[]{return (this.db.prepare('SELECT value FROM codex_auth_operations ORDER BY rowid').all() as {value:string}[]).map(row=>JSON.parse(row.value));}
  authPending():LocalAuthOperation[]{return this.authOperations().filter(row=>!authTerminal(row.progress.status));}
  authOutbox():CodexAuthProgress[]{return this.authOperations().filter(row=>row.progress.sequence>row.ack).slice(0,20).map(row=>row.progress);}
  authAck(id:string,sequence:number):void{const row=this.authOperation(id);if(row&&sequence<=row.progress.sequence)this.authOperation(id,{...row,ack:Math.max(row.ack,sequence)});}
  close(): void {
    this.db.prepare('DELETE FROM runtime_owner WHERE id=1 AND owner=?').run(this.owner);
    this.db.close();
  }
}
