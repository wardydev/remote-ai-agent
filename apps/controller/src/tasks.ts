import {memoryContext,updateTopics} from './conversation-memory.js';
import {kidsTask,type KidsSummarizer} from './kids.js';
import { taskForAgent } from './task-wire.js';
import { randomUUID } from 'node:crypto';
import { MAX_PAYLOAD_BYTES, stopPlan, taskPayloadSchema, type RegistrySnapshot, type TaskEventPayload, type TaskPayload,scriptRequestSchema, type ScriptRequest } from '@remote/protocol';
import type { AgentRegistry } from './agents.js';
import type { TaskRecord, TaskStore } from './task-store.js';

export function formatTask(task: TaskRecord): string {
  return [`Task ${task.id}`, `${task.agentId} / ${task.payload.projectId}/${task.payload.scriptId}`,
    `Action: ${task.payload.action}`, `Status: ${task.status}`, `Berlaku sampai: ${new Date(task.expiresAt).toISOString()}`,
    ...(task.payload.plan ? [`Urutan stop: ${task.payload.plan.join(' → ')}`, ...(task.payload.action === 'restart' && task.payload.plan.length > 1 ? ['Start kembali: '+task.payload.scriptId+' saja.'] : [])] : []),
    ...(task.cancelRequested&&task.payload.action==='plan'?['Rencana diblokir oleh permintaan analisis saja. Buat rencana baru sebelum coding.']:[]),
    ...(task.cancelRequested && !['cancelled','completed','failed'].includes(task.status) ? ['Pembatalan diminta; menunggu verifikasi Agent.'] : []),
    ...(task.status === 'awaiting_approval' ? [`Revisi: ${task.payload.configRevision.slice(0,12)}`, 'Approval single-use; tidak mengeksekusi tanpa persetujuan.'] : []),
    ...(task.status==='unknown'&&!task.result?[task.sequence===0?'Diagnostik: NO_AGENT_EVENT. Belum ada event penerimaan/hasil Agent yang tercatat untuk task ini.':'Diagnostik: RESULT_PENDING. Hasil akhir Agent belum tercatat.','Task tidak diulang otomatis. Agent online hanya membuktikan koneksi; periksa versi/build dan log Agent.']:[]),
    ...(task.payload.approvedPlan&&task.status==='awaiting_approval'?[task.payload.approvedPlan.summary,'File: '+task.payload.approvedPlan.files.join(', '),'Base Git: '+task.payload.approvedPlan.baseCommit,'Rencana: '+task.payload.approvedPlan.hash]:[]),
    ...(task.payload.scriptProposal?[task.payload.scriptProposal.summary,'File: '+task.payload.scriptProposal.entrypoint,'Runtime: '+task.payload.scriptProposal.executable,'Mode: '+task.payload.scriptProposal.mode,'ID: '+(task.payload.scriptProposal.ids.join(', ')||'(tanpa ID)'),'Batas: 90 detik/command; batch berurutan, berhenti pada kegagalan. Project aktif/.env/dependency dipakai; bisa berdampak ke DB/login/browser.']:[]),
    ...(task.payload.testDescription?[task.payload.testDescription]:[]),
    ...(task.result ? [`Hasil: ${task.result.code}`, ...(task.result.processStatus ? [`Proses: ${task.result.processStatus}`] : []),
      ...(task.result.pid ? [`PID: ${task.result.pid}`] : []), ...(task.result.text ? [task.result.text] : [])] : []),
  ].join('\n').slice(0,4000);
}
export interface TaskInput { inputSource:'voice'; voiceMessageId:string }
export class TaskService {
  private busy = false;
  private reconcileAt = 0;
  private closed = false;
  constructor(readonly store: TaskStore, private readonly agents: AgentRegistry, readonly agentId: string,
    private readonly secret: string, private readonly send: (id: string, message: object) => boolean,
    private readonly allowedActor?: string,
  ) {}
  memoryHealthy=true;
  async contextFor(actor:string,projectId:string,text:string){
    if(!this.store.memory)return undefined;
    try{const view=await this.store.memory.read(actor,this.agentId,projectId);const state=updateTopics(view.state,text,view.state.topics.find(topic=>topic.name===view.state.active)?.scriptId??'api');this.memoryHealthy=true;return memoryContext({...view,state});}catch{this.memoryHealthy=false;return undefined;}
  }
  private async rememberInput(actor:string,project:string,script:string,text:string,key:string){if(!this.store.memory)return;try{await this.store.memory.append(actor,this.agentId,project,key,'user',text,script);this.memoryHealthy=true;}catch{this.memoryHealthy=false;if(/\b(?:ganti|ubah)\b.*\b(?:id|browser)\b/i.test(text))throw new Error('MEMORY_UNAVAILABLE');}}
  async remember(task:TaskRecord,text:string,role:'user'|'assistant'='user',key=task.id+':'+role){
    if(!this.store.memory)return;try{await this.store.memory.append(task.actorId,task.agentId,task.payload.projectId,key,role,text,task.payload.scriptId,task.id);if(this.summarizer)await this.store.memory.compact(task.actorId,task.agentId,task.payload.projectId,this.summarizer);this.memoryHealthy=true;}catch{this.memoryHealthy=false;}
  }
  summarizer?:KidsSummarizer;
  private readonly summaryPending=new Map<string,Promise<string>>();
  private readonly summaries=new Map<string,string>();
  async telegramText(task:TaskRecord):Promise<string>{
    const base=kidsTask(task);if(!this.summarizer||task.status!=='completed'||!['ANALYSIS_COMPLETED','SCRIPT_INFO'].includes(task.result?.code??'')||(task.result?.text?.length??0)<1000)return base;
    const key=task.id+':'+task.version;const cached=this.summaries.get(key);if(cached)return cached;
    const pending=this.summaryPending.get(key);if(pending)return pending;
    const work=(async()=>{let text=base;try{const summary=await this.summarizer!(task.result!.text!);text=`Dad, pemeriksaan ${task.payload.projectId}/${task.payload.scriptId} selesai.\nRingkasan AI:\n${summary}\nLaporan asli tersedia di Detail.`;}catch{}if(this.summaries.size>100)this.summaries.clear();this.summaries.set(key,text);return text;})();
    this.summaryPending.set(key,work);try{return await work;}finally{this.summaryPending.delete(key);}
  }
  authGuard?:()=>Promise<boolean>;
  online(): boolean { return !!this.agents.list().find(agent => agent.id === this.agentId && agent.online && agent.capabilities?.includes('script.control')); }
  async register(value: RegistrySnapshot): Promise<void> { await this.store.registry(this.agentId,value); }
  async heartbeat(): Promise<void> { if (!this.closed) await this.store.heartbeat(this.agentId); }
  async submit(actorId: string, action: TaskPayload['action'], projectId: string, scriptId: string, lines: number, updateId: number|string,prompt?: string,input?:TaskInput): Promise<TaskRecord> {
    if (this.allowedActor && actorId !== this.allowedActor) throw new Error('UNAUTHORIZED');
    if (!this.online()) throw new Error('AGENT_OFFLINE');
    if(this.store.activeProject&&await this.store.activeProject(actorId,this.agentId)!==projectId)throw new Error('SELECT_PROJECT');
    if(['code','verify','service-test','discard','apply','rollback','script-plan','script-run'].includes(action))throw new Error('USE_WORKFLOW_COMMAND');
    if(action==='plan'&&!this.capability('code.workflow'))throw new Error('WORKFLOW_UNAVAILABLE');
    if(['analyze','plan'].includes(action)&&this.authGuard&&!await this.authGuard())throw new Error('CODEX_BUSY');
    const registry = await this.store.scripts(this.agentId);
    if (!registry?.projects.some(project => project.id === projectId && project.scripts.some(script => script.id === scriptId && script.enabled !== false))) throw new Error('UNKNOWN_SCRIPT');
    const project = registry.projects.find(project => project.id === projectId)!;
    if (['analyze','plan'].includes(action) && (!project.analysisEnabled || !prompt?.trim())) throw new Error('ANALYSIS_DISABLED');
    const conversationContext=['analyze','plan'].includes(action)?await this.contextFor(actorId,projectId,prompt??''):undefined;
    const payload = taskPayloadSchema.parse({ conversationContext,...input,action,projectId,scriptId,lines,configRevision: registry.configRevision,
      ...(['stop','restart'].includes(action) ? { plan: stopPlan(registry,projectId,scriptId) } : {}),
      ...(['analyze','plan'].includes(action) ? { prompt: prompt!.trim() } : {}) });
    await this.rememberInput(actorId,projectId,scriptId,prompt??`${action} ${scriptId}`,`input:${input?.voiceMessageId??updateId}`);
    const task=await this.store.create(actorId,this.agentId,payload,`telegram:${actorId}:${input?.voiceMessageId ? "voice:"+input.voiceMessageId : updateId}`);
    return task;
  }
  async prepareProcess(actor:string,projectId:string,scriptId:string,action:'start'|'stop'|'restart',key:string,input?:TaskInput):Promise<TaskRecord>{
    if(this.allowedActor&&actor!==this.allowedActor)throw new Error('UNAUTHORIZED');if(!this.online()||await this.store.activeProject?.(actor,this.agentId)!==projectId)throw new Error('PROJECT_CHANGED');const registry=await this.store.scripts(this.agentId);if(!registry?.projects.some(project=>project.id===projectId&&project.scripts.some(script=>script.id===scriptId&&script.enabled!==false)))throw new Error('UNKNOWN_SCRIPT');
    const payload=taskPayloadSchema.parse({...input,action,projectId,scriptId,configRevision:registry.configRevision,confirmationRequired:true,...(['stop','restart'].includes(action)?{plan:stopPlan(registry,projectId,scriptId)}:{})});return this.store.create(actor,this.agentId,payload,'loop-confirm:'+key);
  }
  capability(name:string):boolean{return !!this.agents.list().find(agent=>agent.id===this.agentId&&agent.online&&agent.capabilities?.includes(name as any));}
  async prepareWorkflow(actor:string,parentId:string,action:'code'|'verify'|'discard'|'apply'|'rollback',requestId?:string,input?:TaskInput):Promise<TaskRecord>{
    if(this.allowedActor&&actor!==this.allowedActor)throw new Error('UNAUTHORIZED');
    if(!this.online()||!this.capability('code.workflow'))throw new Error('WORKFLOW_UNAVAILABLE');
    if(['code','verify'].includes(action)&&this.authGuard&&!await this.authGuard())throw new Error('CODEX_BUSY');
    const parent=await this.store.get(parentId,actor);const proposal=action==='code'?parent?.result?.proposal:parent?.payload.approvedPlan;
    if(!parent||parent.cancelRequested||parent.status!=='completed'||!proposal||(action==='code'?parent.result?.code!=='PLAN_READY':parent.result?.code!==(action==='rollback'?'CHANGE_APPLIED':'CODE_READY'))||(action==='code'&&Date.parse(proposal.expiresAt)<=Date.now()))throw new Error('PLAN_UNAVAILABLE');
    const registry=await this.store.scripts(this.agentId);if(parent.agentId!==this.agentId||registry?.configRevision!==parent.payload.configRevision)throw new Error('REGISTRY_CHANGED');
    const project=registry!.projects.find(project=>project.id===parent.payload.projectId);
    if(action==='verify'&&!project?.verifyCommand&&!proposal.verification)throw new Error('VERIFY_UNAVAILABLE');
    const payload=taskPayloadSchema.parse({...input,testDescription:action==='apply'?'Terapkan perubahan terverifikasi ke source aktif. Semua proses project harus dihentikan dahulu. Backup dibuat; restart melalui /run setelah penerapan.':action==='rollback'?'Pulihkan backup perubahan ini. Semua proses harus berhenti; penolakan jika ada edit manual setelah penerapan.':action==='verify'?'Verifikasi: '+(proposal.verification?JSON.stringify(proposal.verification):project!.verifyCommand):action==='discard'?'Buang worktree terpisah hasil coding ini. Project aktif tidak diubah.':undefined,action,projectId:parent.payload.projectId,scriptId:parent.payload.scriptId,configRevision:parent.payload.configRevision,proposalId:proposal.id,proposalHash:proposal.hash,approvedPlan:proposal});
    if(Buffer.byteLength(JSON.stringify(payload))>MAX_PAYLOAD_BYTES-1024)throw new Error('WORKFLOW_PAYLOAD_TOO_LARGE');
    return this.store.create(actor,this.agentId,payload,`workflow:${action}:${parent.id}${action==='code'?'':':'+(requestId??randomUUID())}`);
  }
  async scriptPlan(actor:string,projectId:string,scriptId:string,request:ScriptRequest,prompt:string,requestId:string,input?:TaskInput):Promise<TaskRecord>{
    if(this.allowedActor&&actor!==this.allowedActor)throw new Error('UNAUTHORIZED');
    if(!this.online()||!this.capability('script.oneshot'))throw new Error('SCRIPT_EXECUTION_UNAVAILABLE');
    if(this.authGuard&&!await this.authGuard())throw new Error('CODEX_BUSY');
    const registry=await this.store.scripts(this.agentId);const project=registry?.projects.find(project=>project.id===projectId);
    if(!project?.analysisEnabled||!project.scripts.some(script=>script.id===scriptId&&script.enabled!==false))throw new Error('UNKNOWN_PROJECT');
    const payload=taskPayloadSchema.parse({conversationContext:await this.contextFor(actor,projectId,prompt),...input,action:'script-plan',projectId,scriptId,configRevision:registry!.configRevision,prompt,scriptRequest:scriptRequestSchema.parse(request)});
    await this.rememberInput(actor,projectId,scriptId,prompt,`script-input:${input?.voiceMessageId??requestId}`);
    const task=await this.store.create(actor,this.agentId,payload,`script-plan:${actor}:${input?.voiceMessageId??requestId}`);return task;
  }
  async scriptGuide(actor:string,projectId:string,reference?:string):Promise<TaskRecord>{
    if(this.allowedActor&&actor!==this.allowedActor)throw new Error('UNAUTHORIZED');
    const candidates=reference?[await this.store.get(reference,actor)]:await this.store.scriptGuides?.(actor,this.agentId,projectId)??[];
    const valid=candidates.filter((task):task is TaskRecord=>!!task&&task.actorId===actor&&task.agentId===this.agentId&&task.payload.projectId===projectId&&task.status==='completed'&&!task.cancelRequested&&!!task.result?.scriptProposal&&Date.parse(task.result.scriptProposal.expiresAt)>Date.now());
    if(valid.length!==1)throw new Error(valid.length?'AMBIGUOUS_SCRIPT':'SCRIPT_GUIDE_UNAVAILABLE');return valid[0]!;
  }
  async prepareScriptRun(actor:string,parentId:string):Promise<TaskRecord>{
    if(this.allowedActor&&actor!==this.allowedActor)throw new Error('UNAUTHORIZED');
    if(!this.online()||!this.capability('script.oneshot'))throw new Error('SCRIPT_EXECUTION_UNAVAILABLE');
    const parent=await this.store.get(parentId,actor);const proposal=parent?.result?.scriptProposal;
    if(!parent||parent.agentId!==this.agentId||parent.status!=='completed'||parent.cancelRequested||parent.result?.code!=='SCRIPT_PLAN_READY'||!proposal?.ready||Date.parse(proposal.expiresAt)<=Date.now())throw new Error('SCRIPT_PLAN_UNAVAILABLE');
    const registry=await this.store.scripts(this.agentId);if(registry?.configRevision!==parent.payload.configRevision)throw new Error('REGISTRY_CHANGED');
    const payload=taskPayloadSchema.parse({action:'script-run',projectId:parent.payload.projectId,scriptId:parent.payload.scriptId,configRevision:parent.payload.configRevision,scriptProposal:proposal});
    return this.store.create(actor,this.agentId,payload,'script-run:'+parent.id);
  }
  async holdCoding(actor:string):Promise<number>{
    if(this.allowedActor&&actor!==this.allowedActor)throw new Error('UNAUTHORIZED');
    if(!this.store.holdCoding)throw new Error('CONTEXT_UNAVAILABLE');
    return this.store.holdCoding(actor,this.agentId);
  }
  async approveCoding(actor:string,projectId:string,requestId:string,reference?:string,input?:TaskInput):Promise<TaskRecord|undefined>{
    if(this.allowedActor&&actor!==this.allowedActor)throw new Error('UNAUTHORIZED');
    let parent:TaskRecord|undefined;
    if(reference){
      const selected=await this.store.get(reference,actor);
      if(selected?.agentId!==this.agentId||selected.payload.projectId!==projectId||selected.cancelRequested||(selected.payload.approvedPlan&&Date.parse(selected.payload.approvedPlan.expiresAt)<=Date.now()))throw new Error('PLAN_UNAVAILABLE');
      if(selected.payload.action==='code'&&selected.status==='awaiting_approval'&&selected.approvalId)return this.approve(selected.approvalId,actor,true);
      parent=selected;
    }else{
      if(!this.store.codingPlans)throw new Error('CONTEXT_UNAVAILABLE');
      const plans=await this.store.codingPlans(actor,this.agentId,projectId);
      if(plans.length!==1)throw new Error(plans.length?'AMBIGUOUS_PLAN':'PLAN_UNAVAILABLE');parent=plans[0];
    }
    if(parent?.payload.action==='code'&&parent.status==='awaiting_approval'&&parent.approvalId)return this.approve(parent.approvalId,actor,true);
    const task=await this.prepareWorkflow(actor,parent!.id,'code',requestId,input);
    if(task.status!=='awaiting_approval'||!task.approvalId)return task;
    return this.approve(task.approvalId,actor,true);
  }
  async serviceTest(actor:string,projectId:string,testId:string,credentialId:string|undefined,credentialVersion:string|undefined,requestId:string,input?:TaskInput):Promise<TaskRecord>{
    if(this.allowedActor&&actor!==this.allowedActor)throw new Error('UNAUTHORIZED');
    if(!this.online()||!this.capability('service.testing'))throw new Error('WORKFLOW_UNAVAILABLE');
    const registry=await this.store.scripts(this.agentId);const test=registry?.projects.find(project=>project.id===projectId)?.serviceTests?.find(test=>test.id===testId);
    if(!test)throw new Error('UNKNOWN_TEST');
    const payload=taskPayloadSchema.parse({...input,action:'service-test',projectId,scriptId:test.scriptId,testId,configRevision:registry!.configRevision,credentialId,credentialVersion,
      testDescription:`${test.name}: ${test.method} ${test.url}\nDampak: ${test.effect}\nCredential: ${credentialId??'tanpa cookie'}; versi ${credentialVersion??'—'}. Endpoint service aktif terdaftar; hasil coding belum diterapkan. Tidak mengikuti redirect atau retry.`});
    if(Buffer.byteLength(JSON.stringify(payload))>MAX_PAYLOAD_BYTES-1024)throw new Error('WORKFLOW_PAYLOAD_TOO_LARGE');
    return this.store.create(actor,this.agentId,payload,`service-test:${actor}:${input?.voiceMessageId??requestId}`);
  }
  async approve(id: string, actor: string, accept: boolean): Promise<TaskRecord | undefined> {
    if (this.allowedActor && actor !== this.allowedActor) return;
    if (accept && !this.online()) throw new Error('AGENT_OFFLINE');
    if(accept&&this.store.activeProject){const active=await this.store.activeProject(actor,this.agentId);const records=await this.store.list(actor);let task=records.find(value=>value.approvalId===id);if(!task&&this.store.approvalTask)task=await this.store.approvalTask(id,actor);if(!task||active!==task.payload.projectId)throw new Error('SELECT_PROJECT');}
    return this.store.approve(id,actor,accept);
  }
  async event(value: TaskEventPayload): Promise<boolean> {const accepted=await this.store.event(this.agentId,value);if(accepted&&this.allowedActor&&['completed','failed','unknown'].includes(value.status)){const task=await this.store.get(value.taskId,this.allowedActor);if(task&&value.result)await this.remember(task,JSON.stringify({action:task.payload.action,status:value.status,result:value.result.code,text:value.result.text}), 'assistant',task.id+':event:'+value.sequence);}return accepted;}
  async disconnect(): Promise<void> { await this.store.recover(this.agentId,true); }
  async tick(): Promise<void> {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      await this.store.recover(this.agentId);
      if (!this.online()) return;
      for (const task of await this.store.cancellations?.(this.agentId,this.allowedActor) ?? []) {
        this.send(this.agentId,this.message('task.cancel',{ taskId: task.id,actorId: task.actorId }));
      }
      if (Date.now() - this.reconcileAt > 10_000) {
        this.reconcileAt = Date.now();
        const ids = await this.store.uncertain(this.agentId);
        if (ids.length) this.send(this.agentId, this.message('task.reconcile', { taskIds: ids }));
      }
      const task = await this.store.claim(this.agentId,this.secret,this.allowedActor);
      // Persist dispatched before network I/O. A lost send is unknown; never
      // replay task.execute merely because no acknowledgement arrived.
      if (task && (this.closed || !this.send(this.agentId,this.message('task.execute',taskForAgent(task))))) await this.disconnect();
    } finally { this.busy = false; }
  }
  async close(): Promise<void> {
    this.closed = true;
    while (this.busy) await new Promise(resolve => setTimeout(resolve,50));
    await this.disconnect();
  }
  private message(type: string, payload: object) {
    return { version: 1,messageId: randomUUID(),agentId: this.agentId,timestamp: new Date().toISOString(),type,payload };
  }
}
