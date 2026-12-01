import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { redactText, workflowPath } from '@remote/protocol';

const excluded = /(?:^|\/)(?:\.git|\.env[^/]*|node_modules|vendor|uploads|dist|build|coverage|temp[^/]*|\.codex|\.agents|\.aws|\.ssh|\.npm|\.pnpm|logs?|data|backups?|sessions?|profiles?|\.next)(?:\/|$)|cookie|credential|secret|password|token|state|results|(?:package-lock|yarn\.lock|pnpm-lock)|\.pem$|\.key$/i;
export function publicSource(file: string): boolean {
  return workflowPath.safeParse(file).success && !excluded.test(file) && /\.(?:[cm]?js|jsx|tsx?|php|json|css|html|md|py|go|rs|sql|ya?ml)$/i.test(file);
}
/** Inventory only regular files within the registered project; never follow links. */
export function projectInventory(root: string): string[] {
  const files: string[] = []; let entries = 0;
  const visit = (directory: string, prefix: string, depth: number) => {
    if (depth > 12) return;
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a,b)=>a.name.localeCompare(b.name))) {
      if (++entries > 12000) throw new Error('SOURCE_INVENTORY_LIMIT');
      const relative = prefix + entry.name;
      if (excluded.test(relative) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(path.join(directory,entry.name),relative+'/',depth+1);
      else if (entry.isFile() && publicSource(relative)) files.push(relative);
    }
  };
  visit(root,'',0); return files;
}
export function selectSource(root: string, candidates: string[], question: string, preferred: string[] = [], secrets: string[] = [], strict = false): Record<string,string> {
  const terms = question.toLowerCase().match(/[a-z0-9_-]{3,}/g) ?? [];
  const score = (file: string) => (question.toLowerCase().includes(file.toLowerCase()) ? 100 : 0) + terms.reduce((sum,term)=>sum+(file.toLowerCase().includes(term)?5:0),0) + (preferred.includes(file)?2:0) + (/^(?:package\.json|app\.[cm]?js|server\.[cm]?js)$/.test(file)?1:0);
  const selected: Record<string,string> = {}; let total = 0;
  for (const file of [...new Set(candidates)].filter(publicSource).sort((a,b)=>score(b)-score(a)||a.localeCompare(b))) {
    const target = path.join(root,file); const stat = lstatSync(target);
    const canonical = realpathSync(target); const relative=path.relative(root,canonical);
    if (!stat.isFile() || stat.isSymbolicLink() || relative.startsWith('..') || path.isAbsolute(relative) || stat.size>49152) continue;
    const text=readFileSync(canonical,'utf8');if(text.includes('\0'))continue;
    const redacted=redactText(text,secrets);if(strict&&redacted!==text)continue;
    if(total+Buffer.byteLength(redacted)>131072)continue;
    selected[file]=redacted;total+=Buffer.byteLength(redacted);if(Object.keys(selected).length>=20)break;
  }
  return selected;
}
