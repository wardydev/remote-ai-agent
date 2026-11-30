import { mkdtemp,rm,stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { config as loadEnv } from 'dotenv';
import { normalizeVoice,AudioError } from '../apps/controller/src/voice-audio.js';
import { DeepInfraSpeech,SpeechError } from '../apps/controller/src/speech.js';

loadEnv({path:process.env.ENV_FILE??fileURLToPath(new URL('../.env',import.meta.url))});
const [file,...extra]=process.argv.slice(2);
if(!file||extra.length||!process.env.DEEPINFRA_API_KEY){console.error('Usage: pnpm speech:check <sample.ogg|sample.wav|sample.mp3|sample.m4a>. Requires DEEPINFRA_API_KEY in Controller .env. Makes ONE short STT request; does not run scripts or contact Telegram.');process.exit(1);}
const directory=await mkdtemp(path.join(os.tmpdir(),'remote-agent-voice-'));
try{
 const info=await stat(file);if(!info.isFile()||info.size>20000000)throw new AudioError('TOO_LARGE');
 const output=path.join(directory,'voice.wav');const seconds=await normalizeVoice(path.resolve(file),output,300,new AbortController().signal,process.env.VOICE_CONVERTER_EXECUTABLE);
 const model=process.env.VOICE_STT_MODEL??'openai/whisper-large-v3-turbo';
 const response=await new DeepInfraSpeech(process.env.DEEPINFRA_API_KEY,model).transcribe(output,seconds,new AbortController().signal);
 console.log(JSON.stringify({status:'transcribed',model:response.model,audioSeconds:seconds,transcriptCharacters:response.text.length,estimatedCost:response.cost??null}));
 console.log('STT returned a nonempty transcript. Transcript/raw provider output omitted; Indonesian accuracy still needs a real Telegram voice test.');
}catch(error){console.error(JSON.stringify({status:'failed',code:error instanceof AudioError||error instanceof SpeechError?error.message:'CHECK_FAILED'}));process.exitCode=1;}
finally{await rm(directory,{recursive:true,force:true});}
