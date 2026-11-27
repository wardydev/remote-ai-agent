import { closeSync, copyFileSync, existsSync, ftruncateSync, mkdirSync, openSync, readSync, renameSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';

export function sanitize(text: string, secrets: string[] = []): string {
  let output = text;
  for (const secret of secrets.filter(value => value.length >= 6).sort((a, b) => b.length - a.length)) output = output.split(secret).join('[REDACTED]');
  return output.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
    .replace(/\b(?:sk|sk-proj)-[A-Za-z0-9_-]{10,}/g, '[REDACTED]')
    .replace(/((?:password|passwd|token|secret|api[_-]?key)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi, '$1[REDACTED]')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}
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
}
