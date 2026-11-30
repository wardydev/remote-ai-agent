export interface NamedScript { id: string; name?: string; aliases?: string[]; role?: string; enabled?: boolean }
export const normalizeLabel = (text: string): string => text.toLocaleLowerCase('id-ID').normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
// Equivalence rules only; no edit-distance guessing. This covers registered
// multi-check / multi check / multi cek / multicek without inventing script IDs.
const labelKey = (text: string): string => normalizeLabel(text).replace(/\bcheck\b/g,'cek').replace(/\s/g,'').replace(/check$/,'cek');
export function matchScriptLabels(text: string,scripts: NamedScript[]): NamedScript[] {
 const labels = new Map<string,NamedScript[]>(); let maxWords=8;
 for (const script of scripts) for (const label of [script.id,script.name,...(script.aliases??[])]) {
  if(!label)continue;const normalized=normalizeLabel(label),key=labelKey(normalized);if(!key)continue;
  maxWords=Math.max(maxWords,normalized.split(' ').length);const values=labels.get(key)??[];if(!values.some(value=>value.id===script.id))values.push(script);labels.set(key,values);
 }
 const words=normalizeLabel(text).split(' ');const found:Array<{script:NamedScript;start:number;end:number}>=[];
 for(let start=0;start<words.length;start++)for(let end=start+1;end<=Math.min(words.length,start+maxWords);end++){
  const matches=labels.get(labelKey(words.slice(start,end).join(' ')));
  for(const script of matches??[])found.push({script,start,end});
 }
 // A full registered name wins over a shorter label inside it. Equal-span
 // collisions and separately mentioned scripts remain ambiguous.
 const complete=found.filter(match=>!found.some(other=>other.start<=match.start&&other.end>=match.end&&(other.start<match.start||other.end>match.end)));
 return [...new Map(complete.map(match=>[match.script.id,match.script])).values()];
}
export function targetName(script:NamedScript,scripts:NamedScript[]):string {
 if(script.role==='api'&&scripts.filter(value=>value.enabled!==false&&value.role==='api').length===1)return 'project';
 if(script.role==='bot-login'&&scripts.filter(value=>value.enabled!==false&&value.role==='bot-login').length===1)return 'bot-login';
 return script.id;
}
export function namedTargets(text:string,scripts:NamedScript[]):string[]{return matchScriptLabels(text,scripts).filter(script=>script.enabled!==false).map(script=>targetName(script,scripts));}
export function exactScriptLabels(text:string,scripts:NamedScript[]):NamedScript[]{
 const key=labelKey(text);return scripts.filter(script=>[script.id,script.name,...(script.aliases??[])].some(label=>label&&labelKey(label)===key));
}
