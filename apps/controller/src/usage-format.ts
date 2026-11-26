import type { UsageError } from '@remote/protocol';
import type { UsageView } from './usage.js';

const reasons: Record<UsageError, string> = {
  OFFLINE: 'Agent tidak terjangkau.',
  UNSUPPORTED: 'Pembacaan limit belum didukung. Periksa versi Agent dan Codex serta login ChatGPT.',
  TIMEOUT: 'Pembacaan limit melewati batas waktu.',
  CODEX_NOT_FOUND: 'Executable Codex belum ditemukan pada akun Windows Agent.',
  NOT_AUTHENTICATED: 'Codex belum login pada akun Windows Agent.',
  INVALID_RESPONSE: 'Format data Codex belum dapat dibaca.',
  UNAVAILABLE: 'Data limit Codex sementara tidak tersedia.',
  DISABLED: 'Pembacaan usage dinonaktifkan pada Agent.',
};
export function formatTime(value: string | number, timezone = 'Asia/Makassar'): string {
  const date = typeof value === 'number' ? new Date(value * 1000) : new Date(value);
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'short', timeStyle: 'medium', timeZone: timezone,
  }).format(date) + ` (${timezone})`;
}
function duration(minutes: number | null): string {
  if (minutes === null) return 'periode tidak tersedia';
  if (minutes === 10_080) return 'mingguan';
  if (minutes % 1440 === 0) return `${minutes / 1440} hari`;
  if (minutes % 60 === 0) return `${minutes / 60} jam`;
  return `${minutes} menit`;
}
export function formatUsage(view: UsageView, timezone = 'Asia/Makassar'): string {
  const lines = [`Codex — ${view.agentId}`];
  if (view.error) lines.push(reasons[view.error]);
  if (!view.usage) return [...lines, 'Belum ada data usage tersimpan.'].join('\n');
  const usage = view.usage;
  lines.push(`Login: ChatGPT${usage.plan === 'unknown' ? '' : ' / ' + usage.plan}`);
  if (view.error) lines.push('DATA TERAKHIR — belum berhasil diperbarui.');
  else if (view.cached) lines.push('Data cache (maksimal 30 detik saat Agent online).');
  for (const bucket of usage.buckets) {
    if (usage.buckets.length > 1 || bucket.id !== 'codex') lines.push(`Limit: ${bucket.id}`);
    for (const window of [bucket.primary, bucket.secondary]) {
      if (!window) continue;
      const remaining = Number((100 - window.usedPercent).toFixed(1));
      lines.push(`${duration(window.windowDurationMins)}: tersisa ${remaining}%`);
      lines.push(`Reset: ${window.resetsAt === null ? 'belum tersedia' : formatTime(window.resetsAt, timezone)}`);
    }
  }
  lines.push(`Diperbarui: ${formatTime(usage.fetchedAt, timezone)}`);
  lines.push('Limit akun ChatGPT; penggunaan di perangkat lain dapat ikut dihitung.');
  // Telegram text limit is 4096 UTF-16 code units. Provider data stays bounded.
  return lines.join('\n').slice(0, 4000);
}
