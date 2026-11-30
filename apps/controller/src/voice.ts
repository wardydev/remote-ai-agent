import { mkdtemp,readdir,lstat,rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Context } from 'grammy';
import { redactText } from '@remote/protocol';
import type { AiRouter } from './ai-telegram.js';
import type { TaskService } from './tasks.js';
import type { SpeechProvider } from './speech.js';
import { SpeechError } from './speech.js';
import type { VoiceStore } from './voice-store.js';
import { AudioError,downloadVoice,normalizeVoice,MAX_VOICE_BYTES } from './voice-audio.js';
export interface VoiceOptions {
 speech:SpeechProvider;store:VoiceStore;maxSeconds:number;maxBytes:number;converter?:string;secrets?:string[];
 request?:typeof fetch;normalize?:typeof normalizeVoice;
}
const explanations:Record<string,string>={
 TOO_LARGE:'Audio melebihi batas ukuran. Kirim voice note yang lebih kecil.',DURATION:'Audio terlalu panjang. Kirim voice note yang lebih singkat.',FORMAT:'Format audio tidak didukung. Kirim voice note Telegram biasa.',DOWNLOAD:'Audio Telegram belum dapat diunduh.',CONVERTER:'Konversi audio belum tersedia. Periksa converter audio pada komputer Controller.',
 NETWORK:'Layanan transkripsi belum terhubung atau timeout.',AUTH:'Akses transkripsi DeepInfra ditolak. Periksa API key dan izin model.',BILLING:'Kredit DeepInfra belum tersedia.',RATE_LIMIT:'Batas transkripsi DeepInfra tercapai.',UNAVAILABLE:'Model transkripsi belum tersedia.',INVALID_AUDIO:'Provider menolak audio.',INVALID_RESPONSE:'Hasil transkripsi tidak valid atau terlalu panjang.',EMPTY_TRANSCRIPT:'Tidak ada ucapan yang dapat dibaca.',CANCELLED:'Pemrosesan voice dibatalkan.',
};
export class VoiceRuntime {
 private active?:{abort:AbortController;promise:Promise<void>};private closed=false;
 constructor(private readonly token:string,private readonly tasks:TaskService,private readonly router:AiRouter,private readonly options:VoiceOptions,private readonly defaultProjectId?:string){}
 async handle(ctx:Context):Promise<void>{
  const voice=ctx.message?.voice;if(!voice)return;
  if(this.closed)return;
  if(this.active){await ctx.reply('Voice sebelumnya masih diproses. Tunggu atau gunakan /cancelvoice.');return;}
  if(!Number.isInteger(voice.duration)||voice.duration<1||voice.duration>this.options.maxSeconds){await ctx.reply('Voice maksimal '+this.options.maxSeconds+' detik. Tidak ada tindakan dijalankan.');return;}
  if(voice.file_size!==undefined&&(!Number.isSafeInteger(voice.file_size)||voice.file_size<1||voice.file_size>this.options.maxBytes)){await ctx.reply('Ukuran voice melebihi batas. Tidak ada tindakan dijalankan.');return;}
  const abort=new AbortController();const actor=String(ctx.from!.id);
  const generation=this.router.generation(actor);
  // Reserve the slot synchronously; subsequent updates cannot start a second job.
  const active={abort,promise:Promise.resolve()};this.active=active;
  active.promise=this.process(ctx,abort.signal,generation).finally(()=>{if(this.active===active)this.active=undefined;});
 }
 cancel():boolean{if(!this.active)return false;this.active.abort.abort();return true;}
 private async scope(actor:string){const registry=await this.tasks.store.scripts(this.tasks.agentId);return JSON.stringify([registry?.configRevision,await this.tasks.store.activeProject?.(actor,this.tasks.agentId)??this.defaultProjectId]);}
 private async process(ctx:Context,signal:AbortSignal,generation:number):Promise<void>{
  let directory:string|undefined;let id:string|undefined;
  try{
   const actor=String(ctx.from!.id),voice=ctx.message!.voice!;
   id=await this.options.store.receive({updateId:ctx.update.update_id,actorId:actor,agentId:this.tasks.agentId,chatId:String(ctx.chat!.id),messageId:ctx.message!.message_id,duration:voice.duration});if(!id)return;
   const scope=await this.scope(actor);if(signal.aborted)throw new AudioError('CANCELLED');
   const progress=await ctx.reply('Voice diterima. Mentranskripsikan ucapan…');
   directory=await mkdtemp(path.join(os.tmpdir(),'remote-agent-voice-'));
   const fileSignal=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
   // grammY types use an EventTarget shim; native Node AbortSignal implements
   // the runtime contract but has a different generic listener declaration.
   const file=await ctx.api.getFile(voice.file_id,fileSignal as unknown as Parameters<typeof ctx.api.getFile>[1]);
   if(!file.file_path)throw new AudioError('DOWNLOAD');
   if(file.file_size!==undefined&&file.file_size>this.options.maxBytes)throw new AudioError('TOO_LARGE');
   const input=path.join(directory,'input.audio'),output=path.join(directory,'voice.wav');
   const bytes=await downloadVoice(this.token,file.file_path,input,Math.min(this.options.maxBytes,MAX_VOICE_BYTES),signal,this.options.request);
   const seconds=await (this.options.normalize??normalizeVoice)(input,output,this.options.maxSeconds,signal,this.options.converter);
   const result=await this.options.speech.transcribe(output,seconds,signal);
   const transcript=redactText(result.text,this.options.secrets).trim();
   if(!transcript||transcript.length>2000)throw new SpeechError('INVALID_RESPONSE');
   await this.options.store.transcribed(id,transcript,result.model,bytes,seconds,result.cost);
   // Delete audio BEFORE intent routing or execution, not just on shutdown.
   await rm(directory,{recursive:true,force:true});directory=undefined;
   if(signal.aborted||this.closed||this.router.generation(actor)!==generation)throw new AudioError('CANCELLED');
   if(await this.scope(actor)!==scope){await ctx.reply('Project atau registry berubah selama transkripsi. Tidak ada tindakan dijalankan; kirim instruksi baru.');await this.options.store.finish(id,'CANCELLED');return;}
   await ctx.api.editMessageText(ctx.chat!.id,progress.message_id,'Transkripsi voice:\n“'+transcript+'”');
   if(signal.aborted||this.closed||this.router.generation(actor)!==generation)throw new AudioError('CANCELLED');
   await this.router.handle(ctx,transcript,{inputSource:'voice',voiceMessageId:id},generation);
   await this.options.store.finish(id,'PROCESSED');
  }catch(error){
   if(id)await this.options.store.finish(id,signal.aborted||this.closed?'CANCELLED':'FAILED').catch(()=>{});
   const code=error instanceof AudioError||error instanceof SpeechError?error.code:undefined;
   if(!this.closed)await ctx.reply((code?explanations[code]:'Pemrosesan voice belum selesai. Periksa /tasks sebelum mengirim ulang.')+' Gunakan teks jika diperlukan.').catch(()=>{});
  }finally{if(directory)await rm(directory,{recursive:true,force:true}).catch(()=>{});}
 }
 async close():Promise<void>{this.closed=true;this.cancel();await this.active?.promise;}
}
export async function cleanupVoiceTemporaryFiles():Promise<void>{
 // Recover private temporary audio left by a crash; never follow symlinks.
 for(const name of await readdir(os.tmpdir())){
  if(!/^remote-agent-voice-[A-Za-z0-9]{6}$/.test(name))continue;
  const folder=path.join(os.tmpdir(),name);const info=await lstat(folder).catch(()=>undefined);
  if(info?.isDirectory()&&!info.isSymbolicLink()&&(!process.getuid||info.uid===process.getuid())&&Date.now()-info.mtimeMs>600000)await rm(folder,{recursive:true,force:true});
 }
}
