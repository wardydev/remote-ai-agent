import { spawn } from 'node:child_process';
import { open,stat,readFile,writeFile } from 'node:fs/promises';
export class AudioError extends Error {constructor(readonly code:'TOO_LARGE'|'DURATION'|'FORMAT'|'DOWNLOAD'|'CONVERTER'|'CANCELLED'){super('AUDIO_'+code);}}
export const MAX_VOICE_BYTES=20_000_000;
export async function downloadVoice(token:string,filePath:string,destination:string,maxBytes:number,signal:AbortSignal,request:typeof fetch=fetch):Promise<number>{
 if(!/^[A-Za-z0-9_/-]+\.(?:oga|ogg|opus|mp3|m4a|wav)$/.test(filePath)||filePath.split('/').some(part=>part==='..'||!part))throw new AudioError('FORMAT');
 let response:Response;try{response=await request('https://api.telegram.org/file/bot'+token+'/'+filePath,{redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});}catch{throw new AudioError(signal.aborted?'CANCELLED':'DOWNLOAD');}
 if(!response.ok){await response.body?.cancel().catch(()=>{});throw new AudioError('DOWNLOAD');}
 const length=response.headers.get('content-length');if(length&&(!/^\d+$/.test(length)||Number(length)>maxBytes)){await response.body?.cancel();throw new AudioError('TOO_LARGE');}
 const reader=response.body?.getReader();if(!reader)throw new AudioError('DOWNLOAD');
 let file:Awaited<ReturnType<typeof open>>|undefined;let bytes=0;
 try{file=await open(destination,'wx',0o600);while(true){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>maxBytes)throw new AudioError('TOO_LARGE');await file.writeFile(chunk.value);}if(!bytes)throw new AudioError('FORMAT');return bytes;}
 catch(error){throw error instanceof AudioError?error:new AudioError(signal.aborted?'CANCELLED':'DOWNLOAD');}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();await file?.close();}
}
export function wavSeconds(audio:Buffer,maxSeconds:number):number{
 if(audio.toString('ascii',0,4)!=='RIFF'||audio.toString('ascii',8,12)!=='WAVE')throw new AudioError('FORMAT');
 let rate=0,alignment=0,dataBytes=0,dataChunks=0;
 for(let i=12;i+8<=audio.length;){const name=audio.toString('ascii',i,i+4),size=audio.readUInt32LE(i+4),start=i+8;if(start+size>audio.length)throw new AudioError('FORMAT');
  if(name==='fmt '){if(size<16||audio.readUInt16LE(start)!==1||audio.readUInt16LE(start+2)!==1||audio.readUInt32LE(start+4)!==16000||audio.readUInt16LE(start+14)!==16)throw new AudioError('FORMAT');rate=audio.readUInt32LE(start+8);alignment=audio.readUInt16LE(start+12);}
  if(name==='data'){dataBytes+=size;dataChunks++;}i=start+size+(size%2);
 }
 if(rate!==32000||alignment!==2||!dataBytes||dataBytes%2||dataChunks!==1)throw new AudioError('FORMAT');
 const duration=dataBytes/rate;if(duration>maxSeconds)throw new AudioError('DURATION');return duration;
}
export async function normalizeVoice(input:string,output:string,maxSeconds:number,signal:AbortSignal,executable?:string):Promise<number>{
 const header=await open(input,'r');const first=Buffer.alloc(256);try{await header.read(first,0,256,0);}finally{await header.close();}
 const known=(first.toString('ascii',0,4)==='OggS'&&first.includes(Buffer.from('OpusHead'))) || first.toString('ascii',0,4)==='RIFF'||first.toString('ascii',0,3)==='ID3'||(first[0]===255&&(first[1]!&224)===224)||first.toString('ascii',4,8)==='ftyp';
 if(!known)throw new AudioError('FORMAT');
 if(signal.aborted)throw new AudioError('CANCELLED');
 const binary=executable??'ffmpeg';
 const maxOutput=Math.ceil((maxSeconds+1)*32000)+65536;
 const args=['-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file,pipe','-threads','1','-filter_threads','1','-i',input,'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-t',String(maxSeconds+1),'-fs',String(maxOutput),'-f','wav',output];
 await new Promise<void>((resolve,reject)=>{
  const child=spawn(binary,args,{shell:false,windowsHide:true,stdio:['ignore','ignore','ignore']});let problem:AudioError|undefined;let settled=false;
  const stop=(code:AudioError['code'])=>{problem??=new AudioError(code);child.kill('SIGKILL');};
  const onAbort=()=>stop('CANCELLED');signal.addEventListener('abort',onAbort,{once:true});if(signal.aborted)onAbort();
  const timeout=setTimeout(()=>stop('CONVERTER'),20000);
  const monitor=setInterval(()=>{void stat(output).then(value=>{if(value.size>maxOutput)stop('DURATION');}).catch(()=>{});},25);
  const done=(error?:Error)=>{if(settled)return;settled=true;clearTimeout(timeout);clearInterval(monitor);signal.removeEventListener('abort',onAbort);if(error)reject(error);else resolve();};
  child.once('error',()=>done(new AudioError('CONVERTER')));child.once('close',code=>done(problem??(code!==0?new AudioError('CONVERTER'):undefined)));
 });
 const info=await stat(output);if(info.size>maxOutput)throw new AudioError('DURATION');
 const audio=await readFile(output);const seconds=wavSeconds(audio,maxSeconds);
 // Normalize to a minimal PCM WAV; exclude container metadata before upload.
 let data:Buffer|undefined;for(let i=12;i+8<=audio.length;){const size=audio.readUInt32LE(i+4);if(audio.toString('ascii',i,i+4)==='data'){data=audio.subarray(i+8,i+8+size);break;}i+=8+size+(size%2);}
 if(!data)throw new AudioError('FORMAT');const clean=Buffer.alloc(44);clean.write('RIFF');clean.writeUInt32LE(36+data.length,4);clean.write('WAVEfmt ',8);clean.writeUInt32LE(16,16);clean.writeUInt16LE(1,20);clean.writeUInt16LE(1,22);clean.writeUInt32LE(16000,24);clean.writeUInt32LE(32000,28);clean.writeUInt16LE(2,32);clean.writeUInt16LE(16,34);clean.write('data',36);clean.writeUInt32LE(data.length,40);await writeFile(output,Buffer.concat([clean,data]),{mode:0o600});
 return seconds;
}
