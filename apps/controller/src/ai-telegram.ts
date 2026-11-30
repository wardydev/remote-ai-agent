import type { Bot, Context } from 'grammy';
import { redactText, resourceId, type RegistrySnapshot } from '@remote/protocol';
import type { TaskService,TaskInput } from './tasks.js';
import { replyTask } from './task-telegram.js';
import type { IntentProvider } from './intent.js';
import { enforceIntent } from './intent.js';
import { guardClarification, mentionedTarget, statusQuestion, clarificationQuestion, targetAnswer } from './intent-rules.js';

export interface AiRouter {
 (actor:string):void;
 handle(ctx:Context,text:string,input?:TaskInput,expectedGeneration?:number):Promise<void>;
 generation(actor:string):number;
 close():Promise<void>;
}
export function installAiCommands(bot: Bot,options: { tasks?: TaskService; intent?: IntentProvider; defaultProjectId?: string; model?: string; secrets?: string[];systemInput?:(ctx:Context,text:string)=>Promise<boolean> }): AiRouter {
  const pending = new Map<string,{ text: string; attempts: number; projectId: string; revision: string; expiresAt: number; input?:TaskInput; question:string }>();
  const busy = new Set<string>();
  let closed=false;const work=new Set<Promise<void>>();
  const generations = new Map<string,number>();
  function reset(actor: string) { pending.delete(actor); generations.set(actor,(generations.get(actor) ?? 0)+1); }
  function targetScript(project: RegistrySnapshot['projects'][number],target?: string) {
    const active = project.scripts.filter(script => script.enabled !== false);
    const role=target==='project'?'api':target==='bot-login'?'bot-login':undefined;
    const candidates=role?active.filter(script=>script.role===role):active.filter(script=>script.id===target);
    return candidates.length===1?candidates[0]:undefined;
  }
  async function project(ctx: Context,explicit?: string) {
    const tasks = options.tasks;
    if (!tasks) throw new Error('TASKS_DISABLED');
    const registry = await tasks.store.scripts(tasks.agentId);
    const selected = explicit ?? await tasks.store.activeProject?.(String(ctx.from!.id),tasks.agentId) ?? options.defaultProjectId;
    const found = registry?.projects.find(value => value.id === selected) ?? (!selected && registry?.projects.length === 1 ? registry.projects[0] : undefined);
    if (!found) throw new Error('SELECT_PROJECT');
    return { tasks,registry: registry!,project: found };
  }
  async function diagnose(ctx: Context,input: string,source?:TaskInput) {
    const actor = String(ctx.from!.id);
    reset(actor);
    const generation=generations.get(actor)??0;
    try {
      let question = input.trim(); let projectId: string | undefined; let scriptId: string | undefined; let scriptFromReply = false;
      const first = question.split(/\s+/)[0] ?? '';
      if (/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(first)) { [projectId,scriptId] = first.split('/'); question = question.slice(first.length).trim(); }
      const replyId = ctx.message?.reply_to_message?.message_id;
      if (!projectId && replyId && options.tasks?.store.taskByMessage) {
        const source = await options.tasks.store.taskByMessage(actor,String(ctx.chat!.id),replyId);
        if (source) { projectId = source.payload.projectId; scriptId = source.payload.scriptId; scriptFromReply = true; }
      }
      if (!question || question.length > 2000) { await ctx.reply('Gunakan /codex [project/script] <pertanyaan>, maksimal 2000 karakter.'); return; }
      const selected = await project(ctx,projectId);
      if(closed||(generations.get(actor)??0)!==generation)return;
      const status = statusQuestion(question,selected.project.scripts);
      const namedTarget = status?.target ?? mentionedTarget(question,selected.project.scripts);
      const target = scriptId && (!scriptFromReply || !namedTarget) ? selected.project.scripts.find(script => script.id === scriptId)
        : status && !status.target ? undefined : targetScript(selected.project,namedTarget ?? 'bot-login');
      if (status) {
        if (status.ambiguous||!target) { await ctx.reply('Status target mana: API project atau bot login PHP? Gunakan /scripts bot-check/api atau /scripts bot-check/bot-login.'); return; }
        await replyTask(ctx,await (source?selected.tasks.submit(actor,'status',selected.project.id,target.id,50,ctx.update.update_id,undefined,source):selected.tasks.submit(actor,'status',selected.project.id,target.id,50,ctx.update.update_id)),selected.tasks); return;
      }
      if (!selected.project.analysisEnabled || !target) { await ctx.reply('Investigasi belum diaktifkan pada registry project.'); return; }
      const task = await selected.tasks.submit(actor,'analyze',selected.project.id,target.id,50,ctx.update.update_id,redactText(question,options.secrets),...(source?[source]:[]));
      await replyTask(ctx,task,selected.tasks);
    } catch { await ctx.reply('Investigasi belum selesai diproses. Periksa /tasks sebelum mengirim ulang, serta /projects, /use, koneksi Agent, dan konfigurasi analysis.'); }
  }
  bot.command('projects',async ctx => {
    try { const registry = await options.tasks?.store.scripts(options.tasks.agentId);
      await ctx.reply(registry ? registry.projects.map(value => `${value.id} — ${value.name}\nAI: ${value.analysisEnabled ? 'read-only' : 'nonaktif'}`).join('\n\n') : 'Registry belum tersedia.');
    } catch { await ctx.reply('Registry sementara tidak tersedia.'); }
  });
  bot.command('use',async ctx => {
    const id = ctx.match.trim();
    if (!resourceId.safeParse(id).success || !options.tasks?.store.useProject) { await ctx.reply('Gunakan /use <project-id> dari /projects.'); return; }
    reset(String(ctx.from!.id));
    try { await options.tasks.store.useProject(String(ctx.from!.id),options.tasks.agentId,id); await ctx.reply(`Project aktif: ${id}`); }
    catch { await ctx.reply('Project tidak dikenal atau penyimpanan context belum siap.'); }
  });
  bot.command('codex',ctx => diagnose(ctx,ctx.match));
  bot.command('cancel',async ctx => {
    const id = ctx.match.trim();
    if (!/^[a-f0-9-]{36}$/i.test(id) || !options.tasks?.store.cancel) { await ctx.reply('Gunakan /cancel <task-id> untuk investigasi Codex.'); return; }
    try { const accepted = await options.tasks.store.cancel(id,String(ctx.from!.id));
      await ctx.reply(accepted ? 'Pembatalan investigasi diminta. Periksa /tasks; hasil cancelled menunggu verifikasi Agent jika proses sudah aktif.' : 'Task tidak ditemukan, sudah selesai, atau bukan investigasi Codex.');
    } catch { await ctx.reply('Pembatalan belum tersimpan. Periksa /tasks sebelum mencoba lagi.'); }
  });
  async function handle(ctx:Context,raw:string,input?:TaskInput,expectedGeneration?:number):Promise<void> {
    const text = input ? raw.trim().replace(/^codex[,:]?\s+/i,'@codex ') : raw.trim(); const actor = String(ctx.from!.id);
    if(closed || expectedGeneration!==undefined&&expectedGeneration!==(generations.get(actor)??0))return;
    if(input&&await options.systemInput?.(ctx,text))return;
    if (/^@codex(?:\s|$)/i.test(text)) { await diagnose(ctx,text.replace(/^@codex\s*/i,''),input); return; }
    if (text.startsWith('/')) { await ctx.reply('Command tidak dikenal. Gunakan /help.'); return; }
    if (/^(batal|batalkan|cancel)$/i.test(text)) { reset(actor); await ctx.reply('Klarifikasi dibatalkan. Untuk task aktif gunakan /cancel <task-id>.'); return; }
    if (!options.intent || !options.tasks) { await ctx.reply('Intent AI belum aktif. Gunakan command pada /help atau @codex.'); return; }
    if (!text || text.length > 2000) { await ctx.reply('Instruksi maksimal 2000 karakter.'); return; }
    if (busy.has(actor)) { await ctx.reply('Instruksi sebelumnya masih dipahami. Command eksplisit tetap tersedia.'); return; }
    busy.add(actor);
    const generation = generations.get(actor) ?? 0;
    await (async () => {
      try {
        if(!input)await ctx.reply('Memahami instruksi…');
        if((generations.get(actor)??0)!==generation)return;
        const replyId = ctx.message?.reply_to_message?.message_id;
        const source = replyId ? await options.tasks!.store.taskByMessage?.(actor,String(ctx.chat!.id),replyId) : undefined;
        const selected = await project(ctx,source?.payload.projectId);
        const previous = pending.get(actor); pending.delete(actor);
        if (closed || (generations.get(actor) ?? 0) !== generation) return;
        if (previous && previous.expiresAt > Date.now() && (previous.projectId !== selected.project.id || previous.revision !== selected.registry.configRevision)) {
          await ctx.reply('Project atau registry berubah sejak klarifikasi. Kirim kembali instruksi lengkap.'); return;
        }
        const clarification = previous && previous.expiresAt > Date.now() ? previous : undefined;
        const status = statusQuestion(text,selected.project.scripts);
        if (status) {
          const sourceScript = selected.project.scripts.find(script => script.id === source?.payload.scriptId);
          const target = status.ambiguous?undefined:targetScript(selected.project,status.target ?? sourceScript?.id);
          if (target) {
            await replyTask(ctx,await (input?selected.tasks.submit(actor,'status',selected.project.id,target.id,50,ctx.update.update_id,undefined,input):selected.tasks.submit(actor,'status',selected.project.id,target.id,50,ctx.update.update_id)),selected.tasks); return;
          }
        }
        const query = clarification ? `${clarification.text}\nTarget/jawaban: ${text}` : text;
        const replyScript = selected.project.scripts.find(script => script.id === source?.payload.scriptId);
        const answer = await options.intent!.classify(text,{ projectId: selected.project.id,
          scripts: selected.project.scripts.filter(script => script.enabled !== false).map(({ id,name,aliases,role }) => ({ id,name,aliases,role })),
          ...(clarification ? { clarification: { request: clarification.text,answer: text,question:clarification.question } } : {}),
          ...(replyScript ? { replyTarget: replyScript.role === 'api' ? 'project' : replyScript.role === 'bot-login' ? 'bot-login' : replyScript.id } : {}) });
        await selected.tasks.store.recordAiUsage?.(actor,options.model ?? 'configured','classified',answer.usage);
        if (closed || (generations.get(actor) ?? 0) !== generation) return;
        const intent = clarification ? guardClarification(clarification.text,text,answer.intent,selected.project.scripts) : enforceIntent(text,answer.intent,selected.project.scripts);
        if (intent.decision === 'clarify') {
          const attempts = (clarification?.attempts ?? 0)+1;
          const knownTarget=targetAnswer(text,selected.project.scripts)??targetAnswer(clarification?.text??'',selected.project.scripts);
          if (attempts >= (knownTarget?3:2)) { await ctx.reply('Instruksi masih ambigu; klarifikasi direset. Kirim instruksi lengkap, misalnya “jalankan multi check”, atau gunakan /run <project>/<script>.'); return; }
          // A new bare target replaces a previous bare target, while an original
          // action/negation is retained when answering a missing-target question.
          const request=clarification&&!(targetAnswer(clarification.text,selected.project.scripts)&&targetAnswer(text,selected.project.scripts))?clarification.text:text;
          const question=clarificationQuestion(request,selected.project.scripts);
          pending.set(actor,{ text: redactText(request,options.secrets).slice(0,2000),attempts,projectId: selected.project.id,revision: selected.registry.configRevision,expiresAt: Date.now()+((clarification?.input??input)?120_000:60_000),input:clarification?.input??input,question });
          await ctx.reply(question); return;
        }
        if (intent.decision === 'noop') { await ctx.reply('Tidak ada tindakan yang dijalankan.'); return; }
        if (intent.decision === 'deny') { await ctx.reply('Instruksi di luar scope. Tersedia kontrol proses dan investigasi read-only; edit/deploy/shell bebas belum diaktifkan.'); return; }
        const target = targetScript(selected.project,intent.target ?? undefined);
        if (!target) { await ctx.reply('Target tersebut belum terdaftar pada project aktif. Gunakan /scripts.'); return; }
        const action = intent.action!;
        const task = await selected.tasks.submit(actor,action,selected.project.id,target.id,50,ctx.update.update_id,
          action === 'analyze' ? redactText(query,options.secrets).slice(0,2000) : undefined,...((clarification?.input??input)?[clarification?.input??input]:[]));
        await replyTask(ctx,task,selected.tasks);
      } catch { await ctx.reply('Pemrosesan instruksi belum selesai. Periksa /tasks sebelum mengirim ulang; AI/koneksi/registry mungkin belum siap.'); }
      finally { busy.delete(actor); }
    })();
  }
  const router=Object.assign(reset,{handle:async(ctx:Context,text:string,input?:TaskInput,generation?:number)=>{const promise=handle(ctx,text,input,generation);work.add(promise);try{await promise;}finally{work.delete(promise);}},generation:(actor:string)=>generations.get(actor)??0,close:async()=>{closed=true;for(const actor of generations.keys())reset(actor);await Promise.allSettled([...work]);}});
  bot.on('message:text',ctx=>{void router.handle(ctx,ctx.message.text).catch(()=>ctx.reply('Instruksi belum diproses. Gunakan /help.').catch(()=>{}));});
  return router;
}
