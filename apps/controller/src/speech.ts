import { readFile } from 'node:fs/promises';
export type SpeechCode = 'NETWORK'|'AUTH'|'BILLING'|'RATE_LIMIT'|'UNAVAILABLE'|'INVALID_AUDIO'|'INVALID_RESPONSE'|'EMPTY_TRANSCRIPT'|'CANCELLED';
export class SpeechError extends Error { constructor(readonly code: SpeechCode) { super('SPEECH_'+code); } }
export interface SpeechResult { text: string; model: string; seconds: number; cost?: number }
export interface SpeechProvider { transcribe(file: string, seconds: number, signal: AbortSignal): Promise<SpeechResult> }
export const speechModels = ['openai/whisper-large-v3-turbo','openai/whisper-large-v3'] as const;
export class DeepInfraSpeech implements SpeechProvider {
 constructor(private readonly key: string,readonly model: string = speechModels[0],private readonly request: typeof fetch = fetch,private readonly fallback = false) {
  if (!(speechModels as readonly string[]).includes(model)) throw new SpeechError('UNAVAILABLE');
 }
 async transcribe(file: string, seconds: number, signal: AbortSignal): Promise<SpeechResult> {
  const audio = await readFile(file); if (audio.length > 10_000_000) throw new SpeechError('INVALID_AUDIO');
  const models = this.fallback && this.model !== speechModels[1] ? [this.model,speechModels[1]] : [this.model];
  for (let attempt=0;attempt<models.length;attempt++) {
   if (signal.aborted) throw new SpeechError('CANCELLED');
   const form = new FormData(); form.append('audio',new Blob([audio],{type:'audio/wav'}),'voice.wav'); form.append('language','id'); form.append('task','transcribe');
   let response: Response;
   try { response = await this.request('https://api.deepinfra.com/v1/inference/'+models[attempt],{
    method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(90000)]),headers:{Authorization:'Bearer '+this.key},body:form,
   }); } catch { throw new SpeechError(signal.aborted?'CANCELLED':'NETWORK'); }
   if (!response.ok) {
    await response.body?.cancel().catch(()=>{});
    // At most one fallback on a definitive model/service failure. No automatic
    // retry on auth, billing, rate limit or an ambiguous network timeout.
    if (attempt+1<models.length && [404,503].includes(response.status)) continue;
    throw new SpeechError(response.status===401||response.status===403?'AUTH':response.status===402?'BILLING':response.status===429?'RATE_LIMIT':response.status===400||response.status===413||response.status===422?'INVALID_AUDIO':'UNAVAILABLE');
   }
   const reader=response.body?.getReader();if(!reader)throw new SpeechError('INVALID_RESPONSE');
   const chunks:Uint8Array[]=[];let bytes=0;
   try { while(true){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>262144)throw new SpeechError('INVALID_RESPONSE');chunks.push(chunk.value);} }
   catch(error){throw error instanceof SpeechError?error:new SpeechError(signal.aborted?'CANCELLED':'NETWORK');}
   finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
   let data:any;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new SpeechError('INVALID_RESPONSE');}
   if(typeof data?.text!=='string'||data.text.length>2000)throw new SpeechError('INVALID_RESPONSE');
   const text=data.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,'').trim();
   if(!text)throw new SpeechError('EMPTY_TRANSCRIPT');
   if(data.inference_status?.status && !['succeeded','success'].includes(data.inference_status.status))throw new SpeechError('UNAVAILABLE');
   const cost=data.inference_status?.cost;
   return {text,model:models[attempt]!,seconds,...(typeof cost==='number'&&Number.isFinite(cost)&&cost>=0?{cost}:{})};
  }
  throw new SpeechError('UNAVAILABLE');
 }
}
