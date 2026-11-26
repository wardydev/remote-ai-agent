import { agentIdSchema, isOwnerPrivateChat } from '@remote/protocol';
import { Bot } from 'grammy';
import type { AgentRegistry } from './agents.js';
import type { UsageService } from './usage.js';
import { formatTime, formatUsage } from './usage-format.js';

export const telegramCommands = [
  { command: 'help', description: 'Panduan command' },
  { command: 'agents', description: 'Koneksi Agent Windows' },
  { command: 'status', description: 'Status Windows dan heartbeat terakhir' },
  { command: 'usage', description: 'Sisa limit akun Codex dari Agent' },
];

export function createTelegramBot(token: string, ownerId: number, registry: AgentRegistry,
  usage: Pick<UsageService, 'read'>,
  options: { defaultAgentId: string; timezone?: string },
) {
  const bot = new Bot(token);
  const recentUpdates = new Set<number>();
  let nextAllowedAt = 0;
  bot.use(async (ctx, next) => {
    if (!isOwnerPrivateChat(ownerId, ctx.from?.id, ctx.chat?.type)) return;
    if (recentUpdates.has(ctx.update.update_id)) return;
    recentUpdates.add(ctx.update.update_id);
    if (recentUpdates.size > 2_000) recentUpdates.delete(recentUpdates.values().next().value!);
    // Bounded in-memory throttling for Phase 0 read-only commands.
    if (Date.now() < nextAllowedAt) return;
    nextAllowedAt = Date.now() + 1_000;
    await next();
  });
  bot.command(['start', 'help'], ctx => ctx.reply(
    'Remote AI Agent\n/agents — koneksi Agent\n/status — status Windows terakhir\n/usage [agent-id] — sisa limit akun Codex\nCommand ini read-only. Kontrol worker, voice, dan coding belum diaktifkan.',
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
  bot.on('message', ctx => ctx.reply('Gunakan /help, /agents, /status, atau /usage. Instruksi eksekusi belum diaktifkan.'));
  // Never log the raw Telegram error: it may contain a token-bearing URL.
  bot.catch(() => console.error('Telegram request failed; credential and raw payload omitted.'));
  return bot;
}
