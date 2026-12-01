import { scriptRequestSchema, type ScriptRequest } from '@remote/protocol';
export function scriptPrompt(text:string,force?:'info'|'prepare'):ScriptRequest|undefined {
 const file=/(?:^|\s|["'`])([A-Za-z0-9_./-]+\.(?:mjs|cjs|js|php|j))(?=$|\s|["'`,.!?])/i.exec(text)?.[1];
 const negated=/\b(jangan|tidak|belum|tanpa|bukan)\b/i.test(text);
 const question=/\?|\b(bagaimana|gimana|apakah|bisakah|cara|kenapa|mengapa|kalau|jika)\b/i.test(text);
 const imperative=/(?:^|\b(?:dan|lalu|kemudian)\s+)(?:(?:tolong|coba|mohon)\s+)?(?:jalankan|eksekusi|siapkan)\b/i.test(text);
 if(!force&&/\b(perbaiki|benahi|fix)\b/i.test(text)&&!imperative)return;
 if(!force&&!((file&&/\b(cari|temukan|jelaskan|cara|jalankan|siapkan|eksekusi|script)\b/i.test(text))||(!file&&imperative&&/\bids?\b/i.test(text))||(!file&&/\b(?:cari|temukan)\b.*\bscript\b/i.test(text))))return;
 const prepare=force==='prepare'||(!force&&!negated&&!question&&imperative);
 if(force==='prepare'&&(negated||question))throw new Error('EXECUTION_NOT_EXPLICIT');
 let ids:string[]=[];
 if(prepare){
  const marker=/\bids?\b\s*(?:(?:ini|berikut)\s*)?[:=]?\s*(.*)$/i.exec(text)?.[1];
  const tail=marker??(file?text.slice(text.indexOf(file)+file.length).trim():text);
  const values=tail.replace(/[.!]$/,'').trim();
  if(values){if(!/^\d+(?:[\s,]+\d+)*$/.test(values))throw new Error('NUMERIC_IDS_REQUIRED');ids=values.split(/[\s,]+/);}
 }
 return scriptRequestSchema.parse({entrypoint:file,ids,prepare});
}
