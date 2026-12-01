import type { OperatorIntent } from './intent.js';

type Target = NonNullable<OperatorIntent['target']>;
import { matchScriptLabels,exactScriptLabels,targetName,type NamedScript } from './script-matching.js';
export type { NamedScript } from './script-matching.js';
export { namedTargets } from './script-matching.js';
const none = (decision: 'clarify' | 'noop' | 'deny'): OperatorIntent => ({ decision,action: null,target: null });
const question = /\?|\b(apakah|kenapa|mengapa|sebaiknya|perlukah|bagaimana|gimana|bisakah|bolehkah|if|kalau|jika)\b/i;
const negation = /\b(jangan|tidak|bukan|tanpa|without|don't|do not)\b/i;
const verbs = '(nyalakan|jalankan|hidupkan|start|matikan|hentikan|stop|restart|restarts?)';
const imperative = new RegExp('^(?:(?:tolong|silakan|mohon|please)\\s+)?'+verbs+'\\b','i');
export function mentionedTarget(text: string,scripts: NamedScript[] = []): Target | undefined {
  const matches=matchScriptLabels(text,scripts);
  if(matches.length)return matches.length===1&&matches[0]!.enabled!==false?targetName(matches[0]!,scripts):undefined;
  const php = /\b(bot[ -]?login|php)\b/i.test(text);
  const api = /\b(api|project|projek|proyek)\b/i.test(text.replace(/\b(?:project|projek|proyek)\s+bot[ -]?login\b/gi,'bot login'));
  return php === api ? undefined : php ? 'bot-login' : 'project';
}
export function targetAnswer(text: string,scripts: NamedScript[] = []): Target | undefined {
  const bare=text.trim().replace(/[.!]+$/,'').replace(/^(?:(?:tolong|mohon|please|script|yang)\s+)+/i,'').replace(/(?:\s+(?:dong|ya|aja|saja|dulu|please))+$/i,'');
  const full=exactScriptLabels(text,scripts);
  const exact=full.length?full:exactScriptLabels(bare,scripts);
  if(exact.length)return exact.length===1&&exact[0]!.enabled!==false?targetName(exact[0]!,scripts):undefined;
  const normalized = bare;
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
    const matches=matchScriptLabels(clause,scripts);
    if(matches.length>1||matches.some(script=>script.enabled===false))return none('clarify');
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
export function actionAnswer(text:string):NonNullable<OperatorIntent['action']>|undefined {
 const clean=text.trim().replace(/[.!]+$/,'');
 if(question.test(clean)||negation.test(clean)||/[`"'{}\n;|&]/.test(clean))return;
 const match=new RegExp('^(?:(?:tolong|silakan|mohon|please)\\s+)?'+verbs+'(?:\\s+(?:saja|dulu|aja))?$','i').exec(clean);
 if(match)return actionOf(match[1]!);
 if(/^(?:cek|lihat|periksa)?\s*(?:status)(?:nya)?$/i.test(clean))return 'status';
 if(/^(?:lihat|cek|tampilkan)?\s*(?:log|logs)$/i.test(clean))return 'logs';
 if(/^(?:analisis|analisa|investigasi)$/i.test(clean))return 'analyze';
 return;
}
function clarifiedRead(request:string,answer:string,scripts:NamedScript[]):OperatorIntent|undefined {
 const target=targetAnswer(answer,scripts);
 const action=actionAnswer(request)??(statusQuestion(request,scripts)?.target===undefined&&statusQuestion(request,scripts)?'status':undefined);
 if(target&&action&&['status','logs','analyze'].includes(action))return {decision:'action',action,target};
 return;
}
export function clarificationQuestion(request:string,scripts:NamedScript[]):string {
 const matches=matchScriptLabels(request,scripts);
 if(matches.length>1)return 'Nama tersebut cocok dengan beberapa script: '+matches.map(script=>`${script.id}${script.name?' ('+script.name+')':''}`).join(', ')+'. Sebutkan script ID dan tindakannya.';
 const target=targetAnswer(request,scripts);
 if(target){const script=scripts.find(value=>targetName(value,scripts)===target&&value.enabled!==false);return `${script?.name??script?.id??target} ingin dijalankan, dihentikan, direstart, dicek statusnya, dilihat lognya, atau diinvestigasi?`;}
 const action=actionAnswer(request)??(statusQuestion(request,scripts)?'status':undefined);
 const labels=scripts.filter(script=>script.enabled!==false).map(script=>script.name??script.id).join(', ');
 if(action)return `Script mana yang ingin ${action==='start'?'dijalankan':action==='stop'?'dihentikan':action==='restart'?'direstart':action==='status'?'dicek statusnya':action==='logs'?'dilihat lognya':'diinvestigasi'}? Pilihan: ${labels}.`;
 return `Mohon perjelas tindakan dan target: ${labels}.`;
}
export function clarifiedMutation(request: string,answer: string,scripts: NamedScript[] = []): OperatorIntent | undefined {
  const requestedTarget=targetAnswer(request,scripts),answeredAction=actionAnswer(answer);
  if(requestedTarget&&answeredAction)return {decision:'action',action:answeredAction,target:requestedTarget};
  const target = targetAnswer(answer,scripts);
  if (!target || question.test(request)) return undefined;
  const requestedAction=imperative.exec(request.trim());
  if(requestedAction&&!negation.test(request)&&!/[`"'{}\n;|&]/.test(request)){
    const collisions=exactScriptLabels(request.slice(requestedAction[0].length).trim(),scripts).filter(script=>script.enabled!==false);
    if(collisions.length>1&&collisions.some(script=>targetName(script,scripts)===target))return {decision:'action',action:actionOf(requestedAction[1]!),target};
  }
  const original = explicitMutation(request,scripts);
  if (original) return original.decision === 'action' && original.target === target ? original : none('clarify');
  // undefined may also mean several targets were named; it is not proof that
  // the target was missing. Only the exact colliding-label case above resolves.
  if(matchScriptLabels(request,scripts).length||/\b(api|project|projek|proyek|php|bot[ -]?login)\b/i.test(request))return none('clarify');
  if (negation.test(request) || /[`"'{}\n;|&]/.test(request)) return undefined;
  const match = imperative.exec(request.trim());
  if (!match || mentionedTarget(request,scripts) || new RegExp('\\b'+verbs+'\\b','i').test(request.slice(match[0].length))) return undefined;
  return { decision: 'action',action: actionOf(match[1]!),target };
}
export function safeIntent(text: string,proposal: OperatorIntent,scripts: NamedScript[] = []): OperatorIntent {
  if (/shell\s+bebas|hapus\s+(?:semua|seluruh)|(?:kirim|tampilkan).*(?:api.?key|password|credential)/i.test(text)) return none('deny');
  if(proposal.decision==='deny')return proposal;
  const explicit = explicitMutation(text,scripts);
  if (explicit) return explicit;
  const matches=matchScriptLabels(text,scripts);
  if(matches.length>1||matches.some(script=>script.enabled===false))return none('clarify');
  if(proposal.decision==='action'&&(targetAnswer(text,scripts)||actionAnswer(text)))return none('clarify');
  const proposedScript=scripts.find(script=>script.id===proposal.target&&script.enabled!==false);
  const proposedTarget=proposedScript?targetName(proposedScript,scripts):proposal.target;
  if(proposal.decision==='action'&&matches.length===1&&proposedTarget!==targetName(matches[0]!,scripts))return none('clarify');
  if (proposal.decision === 'action' && ['start','stop','restart'].includes(proposal.action!)) {
    if (targetAnswer(text,scripts) || negation.test(text) || question.test(text) || /[`"'{}\n;|&]/.test(text)) return none('clarify');
    const evidence=proposal.action==='start'?/\b(nyalakan|jalankan|hidupkan|start|dinyalakan|dijalankan|dihidupkan|nyalain|jalanin|hidupin)\b/i:proposal.action==='stop'?/\b(matikan|hentikan|stop|dimatikan|dihentikan|matiin)\b/i:/\b(restart|restarts|direstart)\b/i;
    if(!evidence.test(text))return none('clarify');
  }
  return proposal;
}
export function guardClarification(request: string,answer: string,proposal: OperatorIntent,scripts: NamedScript[] = []): OperatorIntent {
  if(proposal.decision==='deny'||safeIntent(request,none('clarify'),scripts).decision==='deny')return none('deny');
  if(/^(?:jangan|tidak|batal|batalkan|cancel)\b/i.test(answer.trim())&&!question.test(answer))return none('noop');
  const targetOnly=targetAnswer(request,scripts);
  if(targetOnly&&actionAnswer(answer))return clarifiedMutation(request,answer,scripts)!;
  const resolved = clarifiedMutation(request,answer,scripts)??clarifiedRead(request,answer,scripts);
  if (resolved) return resolved;
  if(targetAnswer(answer,scripts)&&targetOnly)return none('clarify');
  if (explicitMutation(answer,scripts)) return safeIntent(answer,proposal,scripts);
  const guarded = safeIntent(request,proposal,scripts);
  // An unresolved action/target or a fresh negation in the answer is not consent
  // to perform a mutation, even if the provider guesses a valid enum combination.
  if (guarded.decision === 'action' && ['start','stop','restart'].includes(guarded.action!)) return none('clarify');
  return guarded;
}
export function statusQuestion(text: string,scripts: NamedScript[] = []): { action: 'status'; target?: Target; ambiguous?:true } | undefined {
  if (!/\b(status|jalan|berjalan|running|aktif|hidup|mati|nyala)\b/i.test(text)) return undefined;
  if (/\b(cara|pola|pattern|patter|pengecekan|kode|fungsi|file|router?|analisis|analisa|periksa\s+kode|source|log|kenapa|mengapa|perbaiki|timeout|error|kendala|masalah)\b/i.test(text)) return undefined;
  if (/\b(nyalakan|jalankan|hidupkan|matikan|hentikan|restart|start|stop|hapus|deploy)\b/i.test(text)) return undefined;
  if (!/\?|\b(apakah|cek|lihat|status|saat ini|sekarang|sedang)\b/i.test(text)) return undefined;
  return { action: 'status',target: mentionedTarget(text,scripts),...(matchScriptLabels(text,scripts).length>1?{ambiguous:true as const}:{}) };
}
