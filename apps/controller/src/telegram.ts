import {installTerminalProjects} from './telegram-projects.js';
import type{AgentLoop}from'./agent-loop.js';
import type { CredentialService } from './credentials.js';
import { agentIdSchema, isOwnerPrivateChat } from '@remote/protocol';
import { Bot,type Context } from 'grammy';
import type { AgentRegistry } from './agents.js';
import type { UsageService } from './usage.js';
import { formatTime, formatUsage } from './usage-format.js';
import { installTaskCommands } from './task-telegram.js';
import type { TaskService } from './tasks.js';
import type { IntentProvider } from './intent.js';
import { VoiceRuntime,type VoiceOptions } from './voice.js';
import { installAiCommands } from './ai-telegram.js';

export const telegramCommands = [
  { command: 'help', description: 'Panduan command' },
  { command: 'agents', description: 'Koneksi Agent Windows' },
  { command: 'status', description: 'Status Windows dan heartbeat terakhir' },
  { command: 'usage', description: 'Sisa limit akun Codex dari Agent' },
  { command: 'tasks', description: 'Histori dan status task' },
  { command: 'scripts', description: 'Registry dan status worker' },
  { command: 'run', description: 'Start script terdaftar' },
  { command: 'stop', description: 'Stop script terdaftar' },
  { command: 'restart', description: 'Restart script terdaftar' },
  { command: 'logs', description: 'Log script yang disanitasi' },
  { command: 'projects',description: 'Daftar project dan buka terminal' },{ command: 'use',description: 'Pilih project aktif' },
  {command:'scriptinfo',description:'Cari script dan jelaskan cara pakainya'},
  {command:'execscript',description:'Siapkan script sekali jalan dengan approval'},
  {command:'fix',description:'Identifikasi dan rencana perbaikan sebelum coding'},
  {command:'testservice',description:'Uji endpoint terdaftar dengan approval'},
  { command: 'codex',description: 'Investigasi kode/log read-only' },{ command: 'cancel',description: 'Batalkan investigasi Codex' },
  { command: 'cancelloop',description:'Hentikan pemeriksaan Kids yang aktif' },
  { command: 'cancelvoice',description:'Batalkan transkripsi voice aktif' },
];

export function createTelegramBot(token: string, ownerId: number, registry: AgentRegistry,
  usage: Pick<UsageService, 'read'>,
  options: { miniAppUrl?:string;projectAgentIds?:string[];loop?:AgentLoop; defaultAgentId: string; timezone?: string; tasks?: TaskService; credentials?:CredentialService; intent?: IntentProvider; defaultProjectId?: string; model?: string; secrets?: string[];voice?:VoiceOptions },
) {
  const bot = new Bot(token);
  const recentUpdates = new Set<number>();
  let voice:VoiceRuntime|undefined;
  let resetAiContext: ((actor: string) => void) | undefined;
  let nextAllowedAt = 0;
  bot.use(async (ctx, next) => {
    if (!isOwnerPrivateChat(ownerId, ctx.from?.id, ctx.chat?.type)) return;
    if (recentUpdates.has(ctx.update.update_id)) return;
    recentUpdates.add(ctx.update.update_id);
    if (recentUpdates.size > 2_000) recentUpdates.delete(recentUpdates.values().next().value!);
    // Bounded in-memory throttling for Phase 0 read-only commands.
    if (!ctx.callbackQuery && !ctx.message?.text?.startsWith('/cancelvoice')) {
      if (Date.now() < nextAllowedAt) return;
      nextAllowedAt = Date.now() + 1_000;
    }
    if(ctx.message?.text&&!ctx.message.text.startsWith('/cancelvoice')&&voice?.cancel())resetAiContext?.(String(ctx.from!.id));
    if (ctx.message?.text?.startsWith('/')) resetAiContext?.(String(ctx.from!.id));
    await next();
  });
  const terminalProjects=options.miniAppUrl&&options.tasks?installTerminalProjects(bot,options.tasks.store,registry,options.projectAgentIds??[options.defaultAgentId],options.miniAppUrl):undefined;
  bot.command(['start', 'help'], ctx => ctx.match==='projects'&&terminalProjects?terminalProjects(ctx):ctx.reply(
    'Hi Dad, Kids here. Pilih project dahulu lewat /projects.\n/agents /status /usage\n/projects /use <project>\n/tasks [task-id]\n/scripts [project/script]\n/run project/script\n/stop project/script\n/restart project/script\n/logs project/script [1-100]\n/codex [project/script] <pertanyaan> atau @codex <pertanyaan>\n/fix project/script <masalah> — rencana sebelum coding\n/scriptinfo [project/script] <file/pertanyaan>\n/execscript [project/script] <file> [ID...] — siapkan approval\n/testservice project/test-id [credential-id] — approval pengujian\n/cancel <task-id> — investigasi\n/cancelvoice — batalkan transkripsi\nInstruksi bahasa alami tersedia jika intent AI aktif. Start/stop/restart langsung jika target jelas. Stop/restart API mencakup dependants. Voice tersedia jika modul aktif. Coding memerlukan rencana dan approval. Balas rencana dengan “gas koding”; “jangan koding dulu” menahan coding.',
  ));
  bot.command('agents', ctx => {
    const agents = registry.list();
    return ctx.reply(agents.length ? agents.map(agent => `${agent.id}: ${agent.online ? 'online' : 'unreachable'}\nTerakhir terlihat: ${formatTime(new Date(agent.lastSeenAt).toISOString(), options.timezone)}`).join('\n\n') : 'Belum ada Agent terdaftar. Controller tetap aktif.');
  });
  bot.command('status', ctx => {
    const agents = registry.list();
    return ctx.reply(agents.length ? agents.map(agent => {
      const gib = (value: number) => (value / 1024 ** 3).toFixed(1);
      return `${agent.id}: ${agent.online ? 'online' : 'unreachable — data terakhir'}\n`
        + `${agent.metrics.platform} ${agent.metrics.release}\n`
        + `RAM bebas ${gib(agent.metrics.freeMemoryBytes)}/${gib(agent.metrics.totalMemoryBytes)} GiB\n`
        + `Uptime ${Math.floor(agent.metrics.uptimeSeconds / 60)} menit\n`
        + `Terakhir terlihat: ${formatTime(new Date(agent.lastSeenAt).toISOString(), options.timezone)}`;
    }).join('\n\n') : 'Agent belum terhubung. Controller tetap aktif.');
  });
  bot.command('usage', async ctx => {
    const id = ctx.match.trim() || options.defaultAgentId;
    if (!agentIdSchema.safeParse(id).success || (id !== options.defaultAgentId && !registry.list().some(agent => agent.id === id))) {
      await ctx.reply('Agent tidak dikenal. Gunakan /agents atau /usage tanpa argumen.');
      return;
    }
    const message = await ctx.reply(`Membaca limit Codex dari ${id}…`);
    // Release the polling handler immediately; status/help can respond while the
    // Agent reads quotas. Coalescing/caching bounds work to one reader per Agent.
    void usage.read(id).then(view => ctx.api.editMessageText(ctx.chat.id, message.message_id, formatUsage(view, options.timezone)))
      .catch(() => console.error('Usage notification failed; raw error omitted.'));
  });
  installTaskCommands(bot,options.tasks);
  bot.command('cancelvoice',ctx=>{const cancelled=voice?.cancel();router(String(ctx.from!.id));return ctx.reply(cancelled?'Pembatalan voice diminta. Task yang sudah dikirim tetap dapat dilihat di /tasks.':'Tidak ada audio voice aktif. Klarifikasi direset; task yang sudah dikirim tetap dapat dilihat di /tasks.');});
  const systemInput=async(ctx:Context,text:string):Promise<boolean>=>{
    const query=text.toLowerCase().replace(/[.!?]+$/,'').trim();
    if(/^(?:cek|lihat|tampilkan)?\s*(?:usage|kuota|limit)(?: akun)? codex$/.test(query)){
      await ctx.reply(formatUsage(await usage.read(options.defaultAgentId),options.timezone));return true;
    }
    if(/^(?:cek|lihat|tampilkan)?\s*status (?:rdp|windows|server|agent)$/.test(query)){
      const agent=registry.list().find(value=>value.id===options.defaultAgentId);
      await ctx.reply(agent?`${agent.id}: ${agent.online?'online':'unreachable — data terakhir'}\n${agent.metrics.platform} ${agent.metrics.release}\nRAM bebas ${(agent.metrics.freeMemoryBytes/1024**3).toFixed(1)} GiB\nTerakhir terlihat: ${formatTime(new Date(agent.lastSeenAt).toISOString(),options.timezone)}`:'Agent belum terhubung.');return true;
    }
    if(/^(?:lihat|tampilkan|cek)?\s*(?:daftar|list) (?:project|projek|script)$/.test(query)){
      const data=await options.tasks?.store.scripts(options.defaultAgentId);
      await ctx.reply(data?(query.endsWith('script')?data.projects.flatMap(p=>p.scripts.map(s=>`${p.id}/${s.id}${s.enabled===false?' — nonaktif':''}`)):data.projects.map(p=>`${p.id} — ${p.name}`)).join('\n').slice(0,4000):'Registry belum tersedia.');return true;
    }
    return false;
  };
  const router=installAiCommands(bot,{...options,systemInput});resetAiContext=router;
  if(options.voice&&options.tasks)voice=new VoiceRuntime(token,options.tasks,router,options.voice,options.defaultProjectId);

  bot.on('message:voice',ctx=>voice?voice.handle(ctx):ctx.reply('Voice belum aktif. Gunakan teks atau command pada /help.'));
  bot.on('message', ctx => ctx.reply('Gunakan /help untuk melihat command yang tersedia.'));
  // Never log the raw Telegram error: it may contain a token-bearing URL.
  bot.catch(() => console.error('Telegram request failed; credential and raw payload omitted.'));
  return Object.assign(bot,{closeInputs:async()=>{await Promise.all([voice?.close(),router.close()]);}});
}
