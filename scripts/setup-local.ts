import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const envPath = new URL('.env', root);
if (existsSync(envPath)) {
  console.error('.env already exists; refusing to overwrite credentials.');
  process.exit(1);
}
let env = readFileSync(new URL('.env.example', root), 'utf8')
  .replace('replace-with-at-least-32-random-characters', randomBytes(32).toString('hex'));
if (process.argv.includes('--import-credentials')) {
  const credentialPath = new URL('credential.md', root);
  if (!existsSync(credentialPath)) {
    console.error('credential.md not found. No configuration written.');
    process.exit(1);
  }
  const fields = new Map<string, string>();
  for (const line of readFileSync(credentialPath, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([^:=]+?)\s*[:=]\s*(.*?)\s*$/.exec(line);
    // Markdown commonly escapes underscores in pasted tokens (\_).
    // Decode punctuation escapes only; never interpret general escape sequences.
    if (match) fields.set(match[1]!.toLowerCase(), match[2]!.replace(/\\([_:\-])/g, '$1'));
  }
  const mappings = [
    ['bot telegram', 'TELEGRAM_BOT_TOKEN', /^\d+:[A-Za-z0-9_-]+$/],
    ['telegram id', 'TELEGRAM_OWNER_ID', /^[1-9]\d*$/],
    ['api key deepinfra', 'DEEPINFRA_API_KEY', /^[A-Za-z0-9_.-]+$/],
  ] as const;
  for (const [label, key, pattern] of mappings) {
    const value = fields.get(label);
    if (!value || !pattern.test(value)) {
      console.error(`Missing/invalid ${key}; no configuration written. Secret omitted.`);
      process.exit(1);
    }
    env = env.replace(new RegExp(`^${key}=$`, 'm'), () => `${key}=${value}`);
  }
  // RDP login and username are intentionally not imported into the application.
}
writeFileSync(envPath, env, { mode: 0o600, flag: 'wx' });
console.log(`Created ${fileURLToPath(envPath)} with a random agent token. Values omitted.`);
console.log('Telegram remains disabled. Review .env before enabling polling.');
