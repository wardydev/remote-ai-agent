import { mkdtempSync,writeFileSync,rmSync,existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { DeepInfraSpeech } from '../apps/controller/src/speech.js';
import { downloadVoice,wavSeconds,normalizeVoice } from '../apps/controller/src/voice-audio.js';
const directories:string[]=[];afterEach(()=>{directories.splice(0).forEach(dir=>rmSync(dir,{recursive:true,force:true}));});
export function wav(seconds=1):Buffer{
 const data=Buffer.alloc(Math.floor(seconds*32000));const header=Buffer.alloc(44);header.write('RIFF');header.writeUInt32LE(data.length+36,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(data.length,40);return Buffer.concat([header,data]);
}
function fixture(){const dir=mkdtempSync(path.join(os.tmpdir(),'raa-speech-test-'));directories.push(dir);const file=path.join(dir,'voice.wav');writeFileSync(file,wav());return{dir,file};}
describe('bounded audio and isolated speech provider',()=>{
 it('uploads only a normalized file with Indonesian transcription options, not a Telegram URL',async()=>{
  const f=fixture();const request=vi.fn(async()=>new Response(JSON.stringify({text:'Cek status API.',inference_status:{status:'succeeded',cost:.00001},tokens:'secret'})));
  const result=await new DeepInfraSpeech('fake-secret',undefined,request as typeof fetch).transcribe(f.file,1,new AbortController().signal);
  expect(result).toEqual({text:'Cek status API.',model:'openai/whisper-large-v3-turbo',seconds:1,cost:.00001});
  const [url,options]=request.mock.calls[0] as unknown as [string,RequestInit];expect(url).toBe('https://api.deepinfra.com/v1/inference/openai/whisper-large-v3-turbo');expect(options.redirect).toBe('error');
  const form=options.body as FormData;expect(form.get('audio')).toBeInstanceOf(Blob);expect(form.get('language')).toBe('id');expect(form.get('task')).toBe('transcribe');expect(JSON.stringify(result)).not.toContain('secret');
 });
 it('falls back at most once on definitive unavailability, never on auth/billing/rate-limit/network errors',async()=>{
  const f=fixture();const request=vi.fn().mockResolvedValueOnce(new Response('',{status:503})).mockResolvedValueOnce(new Response(JSON.stringify({text:'Cek status.'})));
  expect((await new DeepInfraSpeech('key',undefined,request,true).transcribe(f.file,1,new AbortController().signal)).model).toBe('openai/whisper-large-v3');expect(request).toHaveBeenCalledTimes(2);
  for(const status of [401,402,403,429,500]){const send=vi.fn(async()=>new Response('raw-secret',{status}));await expect(new DeepInfraSpeech('key',undefined,send as typeof fetch,true).transcribe(f.file,1,new AbortController().signal)).rejects.toThrow(/^SPEECH_/);expect(send).toHaveBeenCalledOnce();}
  const send=vi.fn(async()=>{throw new Error('token-bearing URL');});await expect(new DeepInfraSpeech('key',undefined,send,true).transcribe(f.file,1,new AbortController().signal)).rejects.toThrow('SPEECH_NETWORK');expect(send).toHaveBeenCalledOnce();
 });
 it('rejects blank, malformed and oversized transcripts/responses without echoing raw output',async()=>{
  const f=fixture();for(const content of ['',JSON.stringify({text:''}),JSON.stringify({text:'a'.repeat(2001)}),'a'.repeat(262145)]){
   await expect(new DeepInfraSpeech('key',undefined,async()=>new Response(content)).transcribe(f.file,1,new AbortController().signal)).rejects.toThrow(/^SPEECH_/);
  }
 });
 it('enforces the actual streamed byte limit and does not follow redirects or arbitrary paths',async()=>{
  const f=fixture();const send=vi.fn(async()=>new Response(new Uint8Array(1025)));
  await expect(downloadVoice('fake-token','voice/file.oga',path.join(f.dir,'download'),1024,new AbortController().signal,send as typeof fetch)).rejects.toThrow('AUDIO_TOO_LARGE');
  expect((send.mock.calls[0] as unknown as any[])[1].redirect).toBe('error');
  await expect(downloadVoice('fake-token','../secret',path.join(f.dir,'never'),1024,new AbortController().signal,send as typeof fetch)).rejects.toThrow('AUDIO_FORMAT');expect(existsSync(path.join(f.dir,'never'))).toBe(false);
 });
 it('measures decoded duration and rejects malformed PCM and duration under-reporting',()=>{
  expect(wavSeconds(wav(1),2)).toBe(1);expect(()=>wavSeconds(wav(3),2)).toThrow('AUDIO_DURATION');const bad=wav();bad.writeUInt16LE(2,22);expect(()=>wavSeconds(bad,2)).toThrow('AUDIO_FORMAT');expect(()=>wavSeconds(wav().subarray(0,50),2)).toThrow('AUDIO_FORMAT');
 });
 it('rejects unrecognized content before invoking any converter',async()=>{
  const f=fixture();writeFileSync(f.file,'https://private-service/internal');await expect(normalizeVoice(f.file,path.join(f.dir,'out.wav'),2,new AbortController().signal,'nonexistent')).rejects.toThrow('AUDIO_FORMAT');
 });
});
