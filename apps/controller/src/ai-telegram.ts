import{telegramHtml}from'./telegram-format.js';
import type{AgentLoop}from'./agent-loop.js';
import {detailKeyboard}from'./task-telegram.js';
import { scriptPrompt } from './script-prompts.js';
import { randomUUID,createHash } from 'node:crypto';
import { matchScriptLabels } from './script-matching.js';
import type { CredentialService } from './credentials.js';
import {InlineKeyboard,type Bot,type Context} from 'grammy';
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
export function installAiCommands(bot: Bot,options: { loop?:AgentLoop; tasks?: TaskService; credentials?:CredentialService; intent?: IntentProvider; defaultProjectId?: string; model?: string; secrets?: string[];systemInput?:(ctx:Context,text:string)=>Promise<boolean> }): AiRouter {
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
    const active=await tasks.store.activeProject?.(String(ctx.from!.id),tasks.agentId);
    if(active&&explicit&&active!==explicit)throw new Error('PROJECT_MISMATCH');
    if(!active&&explicit&&tasks.store.useProject)await tasks.store.useProject(String(ctx.from!.id),tasks.agentId,explicit);
    const selected=explicit??active??(!tasks.store.activeProject?options.defaultProjectId:undefined);
    const found = registry?.projects.find(value => value.id === selected) ?? (!tasks.store.activeProject&&!selected && registry?.projects.length === 1 ? registry.projects[0] : undefined);
    if (!found) throw new Error('SELECT_PROJECT');
    return { tasks,registry: registry!,project: found };
  }
  async function diagnose(ctx: Context,input: string,source?:TaskInput,action:'analyze'|'plan'='analyze') {
    const actor = String(ctx.from!.id);
    reset(actor);
    const generation=generations.get(actor)??0;
    try {
      if(await scriptDiscussion(ctx,input,source))return;
      if(/\b(?:jangan|belum|tidak)\s+(?:(?:mulai|lanjut)\s+)?(?:koding|coding|mengedit|edit\s+kode)\b/i.test(input)){if(!options.tasks)throw new Error();await options.tasks.holdCoding(actor);}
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
      const status = action==='plan'?undefined:statusQuestion(question,selected.project.scripts);
      const namedTarget = status?.target ?? mentionedTarget(question,selected.project.scripts);
      if(!scriptId&&!namedTarget){const context=await selected.tasks.contextFor?.(actor,selected.project.id,question);let remembered:string|undefined;try{remembered=context?JSON.parse(context).topic?.scriptId:undefined;}catch{}scriptId=(selected.project.scripts.some(script=>script.id===remembered&&script.enabled!==false)?remembered:undefined)??await selected.tasks.store.discussionTarget?.(actor,selected.tasks.agentId,selected.project.id);}
      const target = scriptId && (!scriptFromReply || !namedTarget) ? selected.project.scripts.find(script => script.id === scriptId)
        : status && !status.target ? undefined : (targetScript(selected.project,namedTarget ?? 'project')??(!namedTarget&&selected.project.scripts.filter(script=>script.enabled!==false).length===1?selected.project.scripts.find(script=>script.enabled!==false):targetScript(selected.project,namedTarget ?? 'bot-login')));
      if (status) {
        if (status.ambiguous||!target) { await ctx.reply('Status target mana: API project atau bot login PHP? Gunakan /scripts bot-check/api atau /scripts bot-check/bot-login.'); return; }
        await replyTask(ctx,await (source?selected.tasks.submit(actor,'status',selected.project.id,target.id,50,ctx.update.update_id,undefined,source):selected.tasks.submit(actor,'status',selected.project.id,target.id,50,ctx.update.update_id)),selected.tasks); return;
      }
      if (!selected.project.analysisEnabled || !target) { await ctx.reply('Investigasi belum diaktifkan pada registry project.'); return; }
      const task = await selected.tasks.submit(actor,action,selected.project.id,target.id,50,ctx.update.update_id,redactText(question,options.secrets),...(source?[source]:[]));
      await replyTask(ctx,task,selected.tasks);
    } catch { await ctx.reply('Dad, permintaan belum diproses. Pastikan project aktif lewat /projects dan /use. Kids tidak berpindah project otomatis; periksa /tasks sebelum mengulang.'); }
  }
  async function scriptDiscussion(ctx:Context,text:string,input?:TaskInput,force?:'info'|'prepare'):Promise<boolean>{
    try{
      if(/\b(?:cookies?|authorization|session|access_token)["']?\s*[:=]\s*\S+/i.test(text)){await ctx.reply('Jangan kirim credential melalui prompt. Gunakan .env lokal project atau form credential yang sesuai.');return true;}
      let question=text.trim();let projectId:string|undefined;let anchor:string|undefined;
      const first=question.split(/\s+/)[0]??'';
      if(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(first)){[projectId,anchor]=first.split('/');question=question.slice(first.length).trim();}
      const request=scriptPrompt(question,force);if(!request)return false;
      if(!options.tasks)throw new Error('SCRIPT_EXECUTION_UNAVAILABLE');
      const actor=String(ctx.from!.id);const replied=ctx.message?.reply_to_message?.message_id;
      const previous=replied?await options.tasks.store.taskByMessage?.(actor,String(ctx.chat!.id),replied):undefined;
      const selected=await project(ctx,projectId??previous?.payload.projectId);
      let scriptId=anchor;const usePrevious=request.prepare&&!request.entrypoint;
      if(usePrevious){
        const guide=await selected.tasks.scriptGuide(actor,selected.project.id,previous?.id);const proposal=guide.result!.scriptProposal!;
        request.entrypoint=proposal.entrypoint;request.guideId=proposal.id;request.guideHash=proposal.hash;scriptId=guide.payload.scriptId;
      }
      scriptId??=selected.project.scripts.find(script=>script.role==='api'&&script.enabled!==false)?.id??selected.project.scripts.find(script=>script.enabled!==false)?.id;
      if(!scriptId||!question||question.length>2000)throw new Error('SCRIPT_REQUEST_INVALID');
      const task=await selected.tasks.scriptPlan(actor,selected.project.id,scriptId,request,redactText(question,options.secrets),String(ctx.update.update_id),input);await replyTask(ctx,task,selected.tasks);return true;
    }catch(error){
      const code=error instanceof Error?error.message:'';
      await ctx.reply(code==='AMBIGUOUS_SCRIPT'?'Ada beberapa script yang dibahas. Balas pesan cara pakai script yang dipilih, atau sebut path script dan ID secara lengkap.':code==='NUMERIC_IDS_REQUIRED'?'Untuk eksekusi sekali jalan, sebut ID numerik terpisah spasi, misalnya: jalankan update-canva-login.js untuk ID 1 2 3. Flag, command shell dan argumen lain belum didukung.':code==='SCRIPT_GUIDE_UNAVAILABLE'?'Belum ada pembahasan script yang valid. Cari script dan jelaskan cara pakainya dahulu, atau sebut nama file pada permintaan eksekusi.':'Permintaan script belum dijadwalkan. Periksa Agent terbaru, akun Codex, project aktif, dan argumen. Tidak ada script yang dijalankan.');return true;
    }
  }
  bot.callbackQuery(/^ld:([a-f0-9-]{36})$/i,async ctx=>{await ctx.answerCallbackQuery();const detail=await options.loop?.details(ctx.match[1]!,String(ctx.from.id));if(detail)await ctx.reply(detail);});
  bot.command('cancelloop',async ctx=>{options.loop?.cancel(String(ctx.from!.id));await ctx.reply('Ok Dad, pembatalan pemeriksaan diminta. Task yang sudah diterima Agent perlu /cancel <task-id>; tidak ada rollback otomatis.');});
  bot.command('scriptinfo',ctx=>scriptDiscussion(ctx,ctx.match,undefined,'info'));
  bot.command('execscript',ctx=>scriptDiscussion(ctx,ctx.match,undefined,'prepare'));
  bot.command('projects',async ctx => {
    try { const registry = await options.tasks?.store.scripts(options.tasks.agentId);
      await ctx.reply(registry ? registry.projects.map(value => `${value.id} — ${value.name}\nAI: ${value.analysisEnabled ? 'read-only' : 'nonaktif'}`).join('\n\n') : 'Registry belum tersedia.',{reply_markup:registry?new InlineKeyboard(registry.projects.map(project=>[{text:project.name,callback_data:'pr:'+createHash('sha256').update(project.id).digest('hex').slice(0,20)}])):undefined});
    } catch { await ctx.reply('Registry sementara tidak tersedia.'); }
  });
  bot.callbackQuery(/^pr:([a-f0-9]{20})$/,async ctx=>{try{if(!options.tasks?.store.useProject)throw new Error();const registry=await options.tasks.store.scripts(options.tasks.agentId);const matches=registry?.projects.filter(project=>createHash('sha256').update(project.id).digest('hex').slice(0,20)===ctx.match[1])??[];if(matches.length!==1)throw new Error();const id=matches[0]!.id;await options.tasks.store.useProject(String(ctx.from.id),options.tasks.agentId,id);reset(String(ctx.from.id));await ctx.answerCallbackQuery();await ctx.reply(`Ok Dad, sekarang kita membahas ${id}. Mau Kids periksa service yang mana?`);}catch{await ctx.answerCallbackQuery({text:'Project belum bisa dipilih.'});}});
  bot.command('use',async ctx => {
    const id = ctx.match.trim();
    if (!resourceId.safeParse(id).success || !options.tasks?.store.useProject) { await ctx.reply('Gunakan /use <project-id> dari /projects.'); return; }
    reset(String(ctx.from!.id));
    try { await options.tasks.store.useProject(String(ctx.from!.id),options.tasks.agentId,id); await ctx.reply(`Ok Dad, sekarang kita membahas ${id}. Percakapan project lain tetap terpisah.`); }
    catch { await ctx.reply('Project tidak dikenal atau penyimpanan context belum siap.'); }
  });
  bot.command('codex',ctx => diagnose(ctx,ctx.match,undefined,/\b(perbaiki|benahi|fix)\b/i.test(ctx.match)?'plan':'analyze'));
  bot.command('fix',ctx => diagnose(ctx,ctx.match,undefined,'plan'));
  bot.command('testservice',ctx => serviceRequest(ctx,ctx.match));
  bot.command('cancel',async ctx => {
    const id = ctx.match.trim();
    if (!/^[a-f0-9-]{36}$/i.test(id) || !options.tasks?.store.cancel) { await ctx.reply('Gunakan /cancel <task-id> untuk investigasi Codex.'); return; }
    try { const accepted = await options.tasks.store.cancel(id,String(ctx.from!.id));
      await ctx.reply(accepted ? 'Pembatalan investigasi diminta. Periksa /tasks; hasil cancelled menunggu verifikasi Agent jika proses sudah aktif.' : 'Task tidak ditemukan, sudah selesai, atau bukan investigasi Codex.');
    } catch { await ctx.reply('Pembatalan belum tersimpan. Periksa /tasks sebelum mencoba lagi.'); }
  });
  async function serviceRequest(ctx:Context,text:string,input?:TaskInput,natural=false){
    try{
      if(!options.tasks||!options.credentials)throw new Error();
      if(/(?:cookie|cookies|session|token)\s*[:=]|[;=]/i.test(text)){await ctx.reply('Masukkan cookie melalui dashboard Perbaikan & Uji. Sebut hanya ID credential di Telegram.');return;}
      const selected=await project(ctx);
      if(natural&&/\b(jangan|tidak|bukan|tanpa|without|do not)\b/i.test(text)){await ctx.reply('Perjelas pengujian melalui /testservice project/test-id [credential-id], lalu tinjau approval.');return;}
      if(natural){const matches=matchScriptLabels(text,selected.project.serviceTests??[]);if(matches.length!==1){await ctx.reply('Pilih pengujian terdaftar: '+(selected.project.serviceTests??[]).map(test=>test.id+' — '+test.name).join(', '));return;}const credential=/\b(?:credential|kredensial|cookie|cookies)\s+([A-Za-z0-9_-]{1,64})\b/i.exec(text)?.[1];text=selected.project.id+'/'+matches[0]!.id+(credential?' '+credential:'');}
      const tokens=text.trim().split(/\s+/);if(tokens.length>2){await ctx.reply('Gunakan /testservice project/test-id [credential-id].');return;}const explicit=tokens[0]?.split('/');
      const targetProject=explicit?.length===2?await project(ctx,explicit[0]):selected;
      const test=targetProject.project.serviceTests?.find(test=>test.id===(explicit?.length===2?explicit[1]:tokens[0]));
      if(!test){await ctx.reply('Gunakan /testservice project/test-id [credential-id]. Pengujian terdaftar: '+(targetProject.project.serviceTests??[]).map(test=>test.id+' — '+test.name).join(', '));return;}
      const id=tokens[1];let version:string|undefined;
      if(id){const list=await options.credentials.request({id:randomUUID(),action:'list',projectId:targetProject.project.id});version=list.credentials.find(value=>value.id===id&&Date.parse(value.expiresAt)>Date.now())?.version;if(!version){await ctx.reply('Credential belum tersedia atau kedaluwarsa. Periksa dashboard.');return;}}
      const task=await selected.tasks.serviceTest(String(ctx.from!.id),targetProject.project.id,test.id,id,version,String(ctx.update.update_id),input);await replyTask(ctx,task,selected.tasks);
    }catch{await ctx.reply('Pengujian belum dijadwalkan. Periksa Agent, registry test, dan credential dashboard.');}
  }
  async function handle(ctx:Context,raw:string,input?:TaskInput,expectedGeneration?:number):Promise<void> {
    const normalized=raw.trim().replace(/^kids[,:]?\s+/i,'');
    const text = input ? normalized.replace(/^codex[,:]?\s+/i,'@codex ') : normalized; const actor = String(ctx.from!.id);
    if(closed || expectedGeneration!==undefined&&expectedGeneration!==(generations.get(actor)??0))return;
    if(input&&await options.systemInput?.(ctx,text))return;
    if(/\b(?:cookies?|authorization|session|access_token)["']?\s*[:=]\s*\S+/i.test(text)){await ctx.reply('Masukkan credential melalui dashboard Perbaikan & Uji, lalu sebut ID-nya. Nilai cookie tidak diteruskan ke intent/Codex.');return;}
    // Explicit owner messages are handled before intent classification, including voice.
    if(/\b(?:jangan|belum|tidak|stop)\s+(?:(?:mulai|lanjut|jalankan|gas)\s+)?(?:koding|coding|mengedit|edit\s+kode)\b|\b(?:analisis|diskusi|read[- ]only)\s+(?:saja|dulu)\b/i.test(text)){
      try{reset(actor);if(!options.tasks)throw new Error();await options.tasks.holdCoding(actor);await ctx.reply('Mode analisis. Rencana coding lama dan approval yang belum berjalan diblokir; coding aktif diminta berhenti. Perubahan yang sudah dibuat tidak dibatalkan otomatis.');
        const remainder=text.replace(/@codex/ig,'').replace(/(?:jangan|belum|tidak|stop)\s+(?:(?:mulai|lanjut|jalankan|gas)\s+)?(?:koding|coding|mengedit|edit\s+kode)(?:\s+dulu)?/ig,'').replace(/(?:analisis|diskusi|read[- ]only)\s+(?:saja|dulu)/ig,'').trim();
        if(!options.loop||remainder.length<=15){if(remainder.length>15)await diagnose(ctx,remainder,input,'plan');return;}}
      catch{await ctx.reply('Permintaan menahan coding belum tersimpan. Periksa /tasks; jangan menyetujui task lama.');return;}
    }
    if(options.loop&&!text.startsWith('/')){
      let messageId:number|undefined;let previous='';let changedAt=0;
      try{const selected=await project(ctx);const replied=ctx.message?.reply_to_message?.message_id;const reference=replied?await selected.tasks.store.taskByMessage?.(actor,String(ctx.chat!.id),replied):undefined;
        if(reference&&reference.payload.projectId!==selected.project.id){await ctx.reply('Dad, reply berasal dari project lain. Pilih project dahulu.');return;}
        const message=await ctx.reply("Ok Dad, Kids cek sebentar.\nMemahami permintaan…");messageId=message.message_id;
        const output=await options.loop.run({actor,project:selected.project.id,key:`telegram-loop:${actor}:${input?.voiceMessageId??ctx.update.update_id}`,text:text.replace(/^@codex\s*/i,''),replyTask:reference,voice:input},async label=>{if(label===previous||Date.now()-changedAt<900)return;previous=label;changedAt=Date.now();try{await ctx.api.editMessageText(String(ctx.chat!.id),messageId!,telegramHtml('Ok Dad, '+label),{parse_mode:'HTML'});}catch{/* Progress delivery does not authorize or repeat a tool. */}});
        try{await ctx.api.editMessageText(String(ctx.chat!.id),messageId,telegramHtml(output.text),{parse_mode:'HTML',reply_markup:output.task?detailKeyboard(output.task):output.runId?new InlineKeyboard().text('Detail pemeriksaan',`ld:${output.runId}`):undefined});}catch{messageId=(await ctx.reply(telegramHtml(output.text),{parse_mode:'HTML',reply_markup:output.task?detailKeyboard(output.task):output.runId?new InlineKeyboard().text('Detail pemeriksaan',`ld:${output.runId}`):undefined})).message_id;}
        if(output.task){if(['awaiting_approval','queued','dispatched','accepted','running'].includes(output.task.status))await selected.tasks.store.notifyTarget(output.task.id,actor,String(ctx.chat!.id),messageId);else await selected.tasks.store.linkResultMessage?.(output.task.id,actor,String(ctx.chat!.id),messageId,output.task.version);}
      }catch{await ctx.reply('Dad, Kids belum bisa memulai pemeriksaan. Pilih project melalui /projects; periksa database dan koneksi Agent.');}return;
    }
    const consent=/^(?:@codex\s+)?(?:oke[, ]+|ok[, ]+)?gas\s+(?:koding|coding)(?:\s+([a-f0-9-]{36}))?[.!]?$/i.exec(text);
    if(consent){
      try{
        if(!options.tasks)throw new Error();
        const replied=ctx.message?.reply_to_message?.message_id;
        const reference=consent[1]??(replied?await options.tasks.store.taskByMessage?.(actor,String(ctx.chat!.id),replied):undefined)?.id;
        const referenced=reference?await options.tasks.store.get(reference,actor):undefined;
        const selected=await project(ctx,referenced?.payload.projectId);
        const task=await selected.tasks.approveCoding(actor,selected.project.id,String(ctx.update.update_id),reference,input);
        if(task)await replyTask(ctx,task,selected.tasks);else await ctx.reply('Approval sudah digunakan atau kedaluwarsa. Periksa /tasks.');
      }catch(error){await ctx.reply(error instanceof Error&&error.message==='AMBIGUOUS_PLAN'?'Ada beberapa rencana. Balas pesan rencana yang dipilih dengan “gas koding”, atau kirim gas koding <task-id>.':'Belum ada satu rencana valid untuk disetujui. Minta strategi perbaikan dahulu; rencana lama mungkin diblokir, sudah dipakai, atau kedaluwarsa.');}return;
    }
    const switchProject=/^(?:pindah(?:\s+ke)?|pilih|bahas)\s+(?:project|projek)\s+([A-Za-z0-9_-]{1,64})[.!]?$/i.exec(text);
    if(switchProject){try{if(!options.tasks?.store.useProject)throw new Error();await options.tasks.store.useProject(actor,options.tasks.agentId,switchProject[1]!);reset(actor);await ctx.reply(`Ok Dad, project aktif sekarang ${switchProject[1]}. Mau periksa apa?`);}catch{await ctx.reply('Dad, project belum bisa dipilih. Buka /projects.');}return;}
    if(/^(?:kenapa|mengapa|bagaimana|gimana|jelaskan|ganti\s+(?:id|browser)|ubah\s+(?:id|browser)|apa (?:penyebab|perbaikan|risiko)|lanjut(?:kan)?\b)/i.test(text)){await diagnose(ctx,text,input);return;}
    if(await scriptDiscussion(ctx,text.replace(/^@codex\s*/i,''),input))return;
    if (/^@codex(?:\s|$)/i.test(text)) { await diagnose(ctx,text.replace(/^@codex\s*/i,''),input,/\b(perbaiki|benahi|fix)\b/i.test(text)?'plan':'analyze'); return; }
    if(/^(?:(?:tolong|coba|bantu)\s+)?(?:uji|tes|test)\b/i.test(text)){await serviceRequest(ctx,text,input,true);return;}
    if(/^(?:(?:tolong|coba|bantu)\s+)?(?:perbaiki|benahi|fix)\b/i.test(text)){await diagnose(ctx,text,input,'plan');return;}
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
        const answer = await options.intent!.classify(text,{ conversation:await selected.tasks.contextFor?.(actor,selected.project.id,text),projectId: selected.project.id,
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
          await options.tasks!.store.memory?.append(actor,selected.tasks.agentId,selected.project.id,String(ctx.update.update_id)+':user','user',text,knownTarget??'api');
          await options.tasks!.store.memory?.append(actor,selected.tasks.agentId,selected.project.id,String(ctx.update.update_id)+':clarify','assistant',question);
          await ctx.reply(question); return;
        }
        if (intent.decision === 'noop') { await ctx.reply('Tidak ada tindakan yang dijalankan.'); return; }
        if (intent.decision === 'deny') { await ctx.reply('Gunakan /fix project/script <masalah> untuk strategi perbaikan, lalu approve rencana atau balas “gas koding”. Deploy dan shell bebas belum tersedia.'); return; }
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
