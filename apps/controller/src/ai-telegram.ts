import type { Bot, Context } from 'grammy';
import { redactText, resourceId, type RegistrySnapshot } from '@remote/protocol';
import type { TaskService } from './tasks.js';
import { replyTask } from './task-telegram.js';
import type { IntentProvider } from './intent.js';

export function installAiCommands(bot: Bot,options: { tasks?: TaskService; intent?: IntentProvider; defaultProjectId?: string; model?: string; secrets?: string[] }): void {
  const pending = new Map<string,{ text: string; projectId: string; revision: string; expiresAt: number }>();
  const busy = new Set<string>();
  async function project(ctx: Context,explicit?: string) {
    const tasks = options.tasks;
    if (!tasks) throw new Error('TASKS_DISABLED');
    const registry = await tasks.store.scripts(tasks.agentId);
    const selected = explicit ?? await tasks.store.activeProject?.(String(ctx.from!.id),tasks.agentId) ?? options.defaultProjectId;
    const found = registry?.projects.find(value => value.id === selected) ?? (!selected && registry?.projects.length === 1 ? registry.projects[0] : undefined);
    if (!found) throw new Error('SELECT_PROJECT');
    return { tasks,registry: registry!,project: found };
  }
  async function diagnose(ctx: Context,input: string) {
    const actor = String(ctx.from!.id);
    try {
      let question = input.trim(); let projectId: string | undefined; let scriptId: string | undefined;
      const first = question.split(/\s+/)[0] ?? '';
      if (/^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(first)) { [projectId,scriptId] = first.split('/'); question = question.slice(first.length).trim(); }
      const replyId = ctx.message?.reply_to_message?.message_id;
      if (!projectId && replyId && options.tasks?.store.taskByMessage) {
        const source = await options.tasks.store.taskByMessage(actor,String(ctx.chat!.id),replyId);
        if (source) { projectId = source.payload.projectId; scriptId = source.payload.scriptId; }
      }
      if (!question || question.length > 2000) { await ctx.reply('Gunakan /codex [project/script] <pertanyaan>, maksimal 2000 karakter.'); return; }
      const selected = await project(ctx,projectId);
      const target = scriptId ? selected.project.scripts.find(script => script.id === scriptId)
        : selected.project.scripts.find(script => script.role === 'bot-login') ?? selected.project.scripts[0];
      if (!selected.project.analysisEnabled || !target) { await ctx.reply('Investigasi belum diaktifkan pada registry project.'); return; }
      const task = await selected.tasks.submit(actor,'analyze',selected.project.id,target.id,50,ctx.update.update_id,redactText(question,options.secrets));
      await replyTask(ctx,task,selected.tasks);
    } catch { await ctx.reply('Investigasi belum dijadwalkan. Periksa /projects, /use, koneksi Agent, dan konfigurasi analysis.'); }
  }
  bot.command('projects',async ctx => {
    try { const registry = await options.tasks?.store.scripts(options.tasks.agentId);
      await ctx.reply(registry ? registry.projects.map(value => `${value.id} — ${value.name}\nAI: ${value.analysisEnabled ? 'read-only' : 'nonaktif'}`).join('\n\n') : 'Registry belum tersedia.');
    } catch { await ctx.reply('Registry sementara tidak tersedia.'); }
  });
  bot.command('use',async ctx => {
    const id = ctx.match.trim();
    if (!resourceId.safeParse(id).success || !options.tasks?.store.useProject) { await ctx.reply('Gunakan /use <project-id> dari /projects.'); return; }
    try { await options.tasks.store.useProject(String(ctx.from!.id),options.tasks.agentId,id); pending.delete(String(ctx.from!.id)); await ctx.reply(`Project aktif: ${id}`); }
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
  bot.on('message:text',async ctx => {
    const text = ctx.message.text.trim(); const actor = String(ctx.from.id);
    if (/^@codex(?:\s|$)/i.test(text)) { await diagnose(ctx,text.replace(/^@codex\s*/i,'')); return; }
    if (text.startsWith('/')) { await ctx.reply('Command tidak dikenal. Gunakan /help.'); return; }
    if (/^(batal|batalkan|cancel)$/i.test(text)) { pending.delete(actor); await ctx.reply('Klarifikasi dibatalkan. Untuk task aktif gunakan /cancel <task-id>.'); return; }
    if (!options.intent || !options.tasks) { await ctx.reply('Intent AI belum aktif. Gunakan command pada /help atau @codex.'); return; }
    if (!text || text.length > 2000) { await ctx.reply('Instruksi maksimal 2000 karakter.'); return; }
    if (busy.has(actor)) { await ctx.reply('Instruksi sebelumnya masih dipahami. Command eksplisit tetap tersedia.'); return; }
    busy.add(actor);
    await ctx.reply('Memahami instruksi…');
    void (async () => {
      try {
        const replyId = ctx.message.reply_to_message?.message_id;
        const source = replyId ? await options.tasks!.store.taskByMessage?.(actor,String(ctx.chat.id),replyId) : undefined;
        const selected = await project(ctx,source?.payload.projectId);
        const previous = pending.get(actor); pending.delete(actor);
        if (previous && previous.expiresAt > Date.now() && (previous.projectId !== selected.project.id || previous.revision !== selected.registry.configRevision)) {
          await ctx.reply('Project atau registry berubah sejak klarifikasi. Kirim kembali instruksi lengkap.'); return;
        }
        const query = previous && previous.expiresAt > Date.now() ? `Permintaan sebelumnya: ${previous.text}\nJawaban klarifikasi: ${text}` : text;
        const replyScript = selected.project.scripts.find(script => script.id === source?.payload.scriptId);
        const answer = await options.intent!.classify(query,{ projectId: selected.project.id,
          ...(replyScript?.role === 'api' ? { replyTarget: 'project' as const } : replyScript?.role === 'bot-login' ? { replyTarget: 'bot-login' as const } : {}) });
        await selected.tasks.store.recordAiUsage?.(actor,options.model ?? 'configured','classified',answer.usage);
        if (answer.intent.decision === 'clarify') { pending.set(actor,{ text: redactText(query,options.secrets).slice(0,2000),projectId: selected.project.id,revision: selected.registry.configRevision,expiresAt: Date.now()+60_000 }); await ctx.reply('Mohon perjelas tindakan dan target: project API atau bot login?'); return; }
        if (answer.intent.decision === 'noop') { await ctx.reply('Tidak ada tindakan yang dijalankan.'); return; }
        if (answer.intent.decision === 'deny') { await ctx.reply('Instruksi di luar scope. Tersedia kontrol proses dan investigasi read-only; edit/deploy/shell bebas belum diaktifkan.'); return; }
        const role = answer.intent.target === 'project' ? 'api' : 'bot-login';
        const target = selected.project.scripts.find(script => script.role === role);
        if (!target) { await ctx.reply('Target tersebut belum terdaftar pada project aktif. Gunakan /scripts.'); return; }
        const action = answer.intent.action!;
        const task = await selected.tasks.submit(actor,action,selected.project.id,target.id,50,ctx.update.update_id,
          action === 'analyze' ? redactText(query,options.secrets).slice(0,2000) : undefined);
        await replyTask(ctx,task,selected.tasks);
      } catch { await ctx.reply('Instruksi belum dijadwalkan. AI/koneksi/registry mungkin belum siap. Gunakan command eksplisit atau periksa /tasks.'); }
      finally { busy.delete(actor); }
    })();
  });
}
