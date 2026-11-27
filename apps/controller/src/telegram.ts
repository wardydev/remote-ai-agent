import { agentIdSchema, isOwnerPrivateChat } from '@remote/protocol';
import { Bot } from 'grammy';
import type { AgentRegistry } from './agents.js';
import type { UsageService } from './usage.js';
import { formatTime, formatUsage } from './usage-format.js';
import { installTaskCommands } from './task-telegram.js';
import type { TaskService } from './tasks.js';
import type { IntentProvider } from './intent.js';
import { installAiCommands } from './ai-telegram.js';

export const telegramCommands = [
  { command: 'help', description: 'Panduan command' },
  { command: 'agents', description: 'Koneksi Agent Windows' },
  { command: 'status', description: 'Status Windows dan heartbeat terakhir' },
  { command: 'usage', description: 'Sisa limit akun Codex dari Agent' },
  { command: 'tasks', description: 'Histori dan status task' },
  { command: 'scripts', description: 'Registry dan status worker' },
  { command: 'run', description: 'Start script terdaftar' },
  { command: 'stop', description: 'Stop script dengan approval' },
  { command: 'restart', description: 'Restart script dengan approval' },
  { command: 'logs', description: 'Log script yang disanitasi' },
  { command: 'projects',description: 'Project terdaftar' },{ command: 'use',description: 'Pilih project aktif' },
  { command: 'codex',description: 'Investigasi kode/log read-only' },{ command: 'cancel',description: 'Batalkan investigasi Codex' },
];

export function createTelegramBot(token: string, ownerId: number, registry: AgentRegistry,
  usage: Pick<UsageService, 'read'>,
  options: { defaultAgentId: string; timezone?: string; tasks?: TaskService; intent?: IntentProvider; defaultProjectId?: string; model?: string; secrets?: string[] },
) {
  const bot = new Bot(token);
  const recentUpdates = new Set<number>();
  let resetAiContext: ((actor: string) => void) | undefined;
  let nextAllowedAt = 0;
  bot.use(async (ctx, next) => {
    if (!isOwnerPrivateChat(ownerId, ctx.from?.id, ctx.chat?.type)) return;
    if (recentUpdates.has(ctx.update.update_id)) return;
    recentUpdates.add(ctx.update.update_id);
    if (recentUpdates.size > 2_000) recentUpdates.delete(recentUpdates.values().next().value!);
    // Bounded in-memory throttling for Phase 0 read-only commands.
    if (!ctx.callbackQuery) {
      if (Date.now() < nextAllowedAt) return;
      nextAllowedAt = Date.now() + 1_000;
    }
    if (ctx.message?.text?.startsWith('/')) resetAiContext?.(String(ctx.from!.id));
    await next();
  });
  bot.command(['start', 'help'], ctx => ctx.reply(
    'Remote AI Agent\n/agents /status /usage\n/projects /use <project>\n/tasks [task-id]\n/scripts [project/script]\n/run project/script\n/stop project/script — approval\n/restart project/script — approval\n/logs project/script [1-100]\n/codex [project/script] <pertanyaan> atau @codex <pertanyaan>\n/cancel <task-id> — investigasi\nInstruksi bahasa alami tersedia jika intent AI aktif. API stop/restart menyertakan dependants pada approval. Voice dan edit kode belum aktif.',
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
  resetAiContext = installAiCommands(bot,options);
  bot.on('message', ctx => ctx.reply('Gunakan /help untuk melihat command yang tersedia.'));
  // Never log the raw Telegram error: it may contain a token-bearing URL.
  bot.catch(() => console.error('Telegram request failed; credential and raw payload omitted.'));
  return bot;
}
