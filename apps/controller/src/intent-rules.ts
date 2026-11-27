import type { OperatorIntent } from './intent.js';

type Target = NonNullable<OperatorIntent['target']>;
export interface NamedScript { id: string; name?: string; aliases?: string[]; role?: string; enabled?: boolean }
const normalize = (text: string) => text.toLocaleLowerCase('id-ID').normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function namedTargets(text: string,scripts: NamedScript[]): string[] {
  const input = ' '+normalize(text)+' ';
  return [...new Set(scripts.filter(script => script.enabled !== false && [script.id,script.name,...(script.aliases ?? [])].some(label => label && input.includes(' '+normalize(label)+' ')))
    .map(script => script.role === 'api' ? 'project' : script.role === 'bot-login' ? 'bot-login' : script.id))];
}
const none = (decision: 'clarify' | 'noop' | 'deny'): OperatorIntent => ({ decision,action: null,target: null });
const question = /\?|\b(apakah|kenapa|mengapa|sebaiknya|perlukah|bagaimana|gimana|bisakah|bolehkah|if|kalau|jika)\b/i;
const negation = /\b(jangan|tidak|bukan|tanpa|without|don't|do not)\b/i;
const verbs = '(nyalakan|jalankan|hidupkan|start|matikan|hentikan|stop|restart|restarts?)';
const imperative = new RegExp('^(?:(?:tolong|silakan|mohon|please)\\s+)?'+verbs+'\\b','i');
export function mentionedTarget(text: string,scripts: NamedScript[] = []): Target | undefined {
  const named = namedTargets(text,scripts);
  if (named.length) return named.length === 1 ? named[0] : undefined;
  const php = /\b(bot[ -]?login|php)\b/i.test(text);
  const api = /\b(api|project|projek|proyek)\b/i.test(text.replace(/\b(?:project|projek|proyek)\s+bot[ -]?login\b/gi,'bot login'));
  return php === api ? undefined : php ? 'bot-login' : 'project';
}
export function targetAnswer(text: string,scripts: NamedScript[] = []): Target | undefined {
  const exact = scripts.filter(script => script.enabled !== false && [script.id,script.name,...(script.aliases ?? [])].some(label => label && normalize(label) === normalize(text)));
  if (exact.length) return exact.length === 1 ? exact[0]!.role === 'api' ? 'project' : exact[0]!.role === 'bot-login' ? 'bot-login' : exact[0]!.id : undefined;
  const normalized = text.trim().replace(/[.!]+$/,'');
  if (/^(?:project|projek|proyek)(?:\s+api)?$|^api$/i.test(normalized)) return 'project';
  if (/^(?:bot[ -]?login|php)(?:\s+php)?$/i.test(normalized)) return 'bot-login';
  return undefined;
}
function actionOf(verb: string): NonNullable<OperatorIntent['action']> {
  return /^(?:nyalakan|jalankan|hidupkan|start)$/i.test(verb) ? 'start' : /^(?:matikan|hentikan|stop)$/i.test(verb) ? 'stop' : 'restart';
}
// Deliberately narrow local grammar. It handles explicit imperatives, while
// unfamiliar phrasing remains a model proposal subject to the negation guard.
export function explicitMutation(text: string,scripts: NamedScript[] = []): OperatorIntent | undefined {
  if (question.test(text) || /[`"'{}\n;|&]/.test(text)) return undefined;
  const clauses = text.trim().replace(/[.!]+$/,'').split(/\s*(?:,|\b(?:tapi|tetapi|namun|dan|and|but)\b)\s*|\s+(?=jangan\b|tanpa\b)/i).filter(Boolean);
  const positives: Array<{ action: NonNullable<OperatorIntent['action']>; target: Target }> = [];
  const negatives = new Set<Target>(); let sawNegative = false;
  for (const clause of clauses) {
    if (namedTargets(clause,scripts).length > 1) return none('clarify');
    if (negation.test(clause)) {
      if (!/^(?:jangan|tidak|bukan|tanpa|without|don't|do not)\b/i.test(clause)) return undefined;
      sawNegative = true; const target = mentionedTarget(clause,scripts); if (!target) return undefined; negatives.add(target); continue;
    }
    const match = imperative.exec(clause); const target = mentionedTarget(clause,scripts);
    if (!match || !target) return undefined;
    // More than one verb/conditional in a clause is not a single instruction.
    if (new RegExp('\\b'+verbs+'\\b','ig').exec(clause.slice(match[0].length))) return undefined;
    positives.push({ action: actionOf(match[1]!),target });
  }
  if (!positives.length) return sawNegative ? none('noop') : undefined;
  const first = positives[0]!;
  if (positives.some(value => value.action !== first.action || value.target !== first.target) || negatives.has(first.target)) return none('clarify');
  return { decision: 'action',...first };
}
export function clarifiedMutation(request: string,answer: string,scripts: NamedScript[] = []): OperatorIntent | undefined {
  const target = targetAnswer(answer,scripts);
  if (!target || question.test(request)) return undefined;
  const original = explicitMutation(request,scripts);
  if (original) return original.decision === 'action' && original.target === target ? original : none('clarify');
  if (negation.test(request) || /[`"'{}\n;|&]/.test(request)) return undefined;
  const match = imperative.exec(request.trim());
  if (!match || mentionedTarget(request,scripts) || new RegExp('\\b'+verbs+'\\b','i').test(request.slice(match[0].length))) return undefined;
  return { decision: 'action',action: actionOf(match[1]!),target };
}
export function safeIntent(text: string,proposal: OperatorIntent,scripts: NamedScript[] = []): OperatorIntent {
  if (/shell\s+bebas|hapus\s+(?:semua|seluruh)|(?:kirim|tampilkan).*(?:api.?key|password|credential)/i.test(text)) return none('deny');
  const explicit = explicitMutation(text,scripts);
  if (explicit && proposal.decision !== 'deny') return explicit;
  if (proposal.decision === 'action' && ['start','stop','restart'].includes(proposal.action!)) {
    if (targetAnswer(text,scripts) || negation.test(text) || question.test(text) || /[`"'{}\n;|&]/.test(text)) return none('clarify');
  }
  return proposal;
}
export function guardClarification(request: string,answer: string,proposal: OperatorIntent,scripts: NamedScript[] = []): OperatorIntent {
  const resolved = clarifiedMutation(request,answer,scripts);
  if (resolved) return safeIntent(request,proposal.decision === 'deny' ? proposal : resolved,scripts);
  if (explicitMutation(answer,scripts)) return safeIntent(answer,proposal,scripts);
  const guarded = safeIntent(request,proposal,scripts);
  // An unresolved action/target or a fresh negation in the answer is not consent
  // to perform a mutation, even if the provider guesses a valid enum combination.
  if (guarded.decision === 'action' && ['start','stop','restart'].includes(guarded.action!)) return none('clarify');
  return guarded;
}
export function statusQuestion(text: string,scripts: NamedScript[] = []): { action: 'status'; target?: Target } | undefined {
  if (!/\b(status|jalan|berjalan|running|aktif|hidup|mati|nyala)\b/i.test(text)) return undefined;
  if (/\b(analisis|analisa|periksa\s+kode|source|log|kenapa|mengapa|perbaiki|timeout|error|kendala|masalah)\b/i.test(text)) return undefined;
  if (/\b(nyalakan|jalankan|hidupkan|matikan|hentikan|restart|start|stop|hapus|deploy)\b/i.test(text)) return undefined;
  if (!/\?|\b(apakah|cek|lihat|status|saat ini|sekarang|sedang)\b/i.test(text)) return undefined;
  return { action: 'status',target: mentionedTarget(text,scripts) };
}
