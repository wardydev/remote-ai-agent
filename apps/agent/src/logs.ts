import { closeSync, copyFileSync, existsSync, ftruncateSync, mkdirSync, openSync, readSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { redactText } from '@remote/protocol';
import path from 'node:path';

export const sanitize = redactText;
export class WorkerLogs {
  constructor(private readonly directory: string, private readonly secrets: string[] = [], private readonly maxBytes = 5 * 1024 * 1024) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  file(key: string): string { return path.join(this.directory, key.replace('/', '__') + '.log'); }
  open(key: string): number { this.rotate(key); return openSync(this.file(key), 'a', 0o600); }
  rotate(key: string): void {
    const file = this.file(key);
    if (!existsSync(file) || statSync(file).size < this.maxBytes) return;
    if (existsSync(file + '.2')) unlinkSync(file + '.2');
    if (existsSync(file + '.1')) renameSync(file + '.1', file + '.2');
    // Keep the original inode/handle so detached workers keep writing after an
    // Agent restart. Copy-truncate may lose lines written during rotation.
    copyFileSync(file, file + '.1');
    const fd = openSync(file, 'r+');
    try { ftruncateSync(fd, 0); } finally { closeSync(fd); }
  }
  tail(key: string, lines: number): string {
    const file = this.file(key);
    if (!existsSync(file)) return '(belum ada log)';
    const size = statSync(file).size;
    const length = Math.min(size, 64 * 1024);
    const buffer = Buffer.alloc(length);
    const fd = openSync(file, 'r');
    try { readSync(fd, buffer, 0, length, size - length); } finally { closeSync(fd); }
    const content = buffer.toString('utf8').split(/\r?\n/);
    if (length < size) content.shift(); // Discard a potentially cut secret/line.
    // Do not expose a partially written credential before its complete line is
    // available for redaction. Trailing non-newline output waits for completion.
    content.pop();
    return this.redact(content.slice(-Math.min(100, Math.max(1, lines))).join('\n')).slice(-3500) || '(log kosong)';
  }
  redact(value: string): string { return sanitize(value, this.secrets); }
  progress(key: string,quietAfterSeconds: number): string {
    const file = this.file(key);
    if (!existsSync(file)) return 'Belum ada output. Status progress belum diketahui.';
    const seconds = Math.max(0,Math.floor((Date.now()-statSync(file).mtimeMs)/1000));
    return seconds >= quietAfterSeconds ? `Tidak ada output baru selama ${seconds} detik; indikasi perlu diperiksa, belum membuktikan macet (sleep/cooldown mungkin normal).`
      : `Output terakhir ${seconds} detik lalu.`;
  }
}
