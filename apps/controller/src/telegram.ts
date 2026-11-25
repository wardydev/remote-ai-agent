import { isOwnerPrivateChat } from '@remote/protocol';
import { Bot } from 'grammy';
import type { AgentRegistry } from './agents.js';

export function createTelegramBot(token: string, ownerId: number, registry: AgentRegistry) {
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
    'Remote AI Agent — Phase 0\n/agents — koneksi Agent\n/status — status Windows terakhir\nKontrol worker, voice, dan Codex belum diaktifkan.',
  ));
  bot.command('agents', ctx => {
    const agents = registry.list();
    return ctx.reply(agents.length ? agents.map(agent => `${agent.id}: ${agent.online ? 'online' : 'unreachable'}`).join('\n') : 'Belum ada Agent terdaftar.');
  });
  bot.command('status', ctx => {
    const agents = registry.list();
    return ctx.reply(agents.length ? agents.map(agent => {
      const gib = (value: number) => (value / 1024 ** 3).toFixed(1);
      return `${agent.id}: ${agent.online ? 'online' : 'unreachable — data terakhir'}\n`
        + `${agent.metrics.platform} ${agent.metrics.release}\n`
        + `RAM bebas ${gib(agent.metrics.freeMemoryBytes)}/${gib(agent.metrics.totalMemoryBytes)} GiB\n`
        + `Uptime ${Math.floor(agent.metrics.uptimeSeconds / 60)} menit\n`
        + `Terakhir terlihat: ${new Date(agent.lastSeenAt).toISOString()}`;
    }).join('\n\n') : 'Agent belum terhubung. Controller tetap aktif.');
  });
  bot.on('message', ctx => ctx.reply('Phase 0: gunakan /help, /agents, atau /status. Instruksi eksekusi belum diaktifkan.'));
  // Never log the raw Telegram error: it may contain a token-bearing URL.
  bot.catch(() => console.error('Telegram request failed; credential and raw payload omitted.'));
  return bot;
}
