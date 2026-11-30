import { randomUUID } from 'node:crypto';
import { existsSync,copyFileSync,readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import { createTelegramBot } from '../apps/controller/src/telegram.js';
import { TaskService } from '../apps/controller/src/tasks.js';
import type { TaskStore,TaskRecord } from '../apps/controller/src/task-store.js';
import type { VoiceInputRecord,VoiceStore } from '../apps/controller/src/voice-store.js';
import type { SpeechResult } from '../apps/controller/src/speech.js';
import type { TaskPayload } from '../packages/protocol/src/index.js';
const cleanup:Array<()=>Promise<void>>=[];afterEach(async()=>{await Promise.all(cleanup.splice(0).map(fn=>fn()));vi.restoreAllMocks();});
function fixture(text='Jalankan multi check',enabled=true){
 const agents=new AgentRegistry();agents.observe('rdp-01',{hostname:'test',platform:'win32',release:'test',uptimeSeconds:1,totalMemoryBytes:100,freeMemoryBytes:50});agents.setCapabilities('rdp-01',['script.control']);
 const registry={configRevision:'a'.repeat(64),projects:[{id:'bot-check',name:'Bot',analysisEnabled:true,scripts:[{id:'api',role:'api',type:'long-running'},{id:'bot-login',role:'bot-login',type:'long-running'},{id:'multi-check',name:'Multi check',aliases:['multi check'],role:'worker',type:'long-running'}]}]};
 const rows:Array<VoiceInputRecord&{id:string;status:string;transcript?:string;taskId?:string}>=[];
 const voiceStore:VoiceStore={receive:vi.fn(async input=>{if(rows.some(row=>row.updateId===input.updateId))return;const row={...input,id:randomUUID(),status:'processing'};rows.push(row);return row.id;}),
  transcribed:vi.fn(async(id,transcript)=>{Object.assign(rows.find(row=>row.id===id)!,{status:'routing',transcript});}),finish:vi.fn(async(id,code)=>{const row=rows.find(row=>row.id===id)!;if(!row.taskId)row.status=code.toLowerCase();}),recover:vi.fn(async()=>{}),prune:vi.fn(async()=>{})};
 const created:TaskRecord[]=[];
 const store={scripts:vi.fn(async()=>registry),activeProject:vi.fn(async()=> 'bot-check'),notifyTarget:vi.fn(async()=>{}),recordAiUsage:vi.fn(async()=>{}),
  create:vi.fn(async(actorId:string,agentId:string,payload:TaskPayload,key:string)=>{
   const previous=created.find(task=>(task as any).key===key);if(previous)return previous;
   const record:TaskRecord={id:randomUUID(),actorId,agentId,payload,status:'queued',version:1,sequence:0,expiresAt:Date.now()+120000};Object.assign(record,{key});created.push(record);
   if(payload.voiceMessageId){const row=rows.find(row=>row.id===payload.voiceMessageId)!;row.taskId=record.id;row.status='routed';}return record;
  })};
 const tasks=new TaskService(store as unknown as TaskStore,agents,'rdp-01','secret',()=>true,'123');
 const classify=vi.fn(async()=>({intent:{decision:'clarify' as const,action:null,target:null}}));
 const speech={transcribe:vi.fn(async():Promise<SpeechResult>=>({text,model:'openai/whisper-large-v3-turbo',seconds:1}))};
 const request=vi.fn(async()=>new Response(new Uint8Array(64)));const paths:string[]=[];
 const normalize=vi.fn(async(input:string,output:string)=>{paths.push(path.dirname(input));copyFileSync(input,output);return 1;});
 const bot=createTelegramBot('123456:fake-token',123,agents,{read:vi.fn(async()=>({agentId:'rdp-01',cached:false,error:'NOT_AUTHENTICATED' as const}))},{defaultAgentId:'rdp-01',defaultProjectId:'bot-check',tasks,intent:{classify},...(enabled?{voice:{store:voiceStore,speech,maxSeconds:300,maxBytes:20000000,request:request as typeof fetch,normalize,secrets:['secret-value']}}:{})});
 cleanup.push(()=>bot.closeInputs());
 bot.botInfo={id:999,is_bot:true,first_name:'Test',username:'test_bot',can_join_groups:false,can_read_all_group_messages:false,supports_inline_queries:false} as typeof bot.botInfo;
 const calls:Array<{method:string;payload:any}>=[];
 bot.api.config.use(async(_previous,method,payload)=>{calls.push({method,payload});return{ok:true,result:method==='getFile'?{file_id:'audio',file_unique_id:'unique',file_path:'voice/file.oga',file_size:64}:{message_id:55,date:0,chat:{id:123,type:'private'}}} as never;});
 let updateId=100;let now=Date.now();vi.spyOn(Date,'now').mockImplementation(()=>now);
 const message=(voice:boolean,owner=123,group=false):any=>({update_id:++updateId,message:{message_id:updateId,date:0,from:{id:owner,is_bot:false,first_name:'Owner'},chat:{id:group?-1:owner,type:group?'group':'private'},...(voice?{voice:{file_id:'audio',file_unique_id:'unique',duration:1,file_size:64}}:{})}});
 async function sendText(value:string){now+=1100;const update=message(false);update.message.text=value;if(value.startsWith('/'))update.message.entities=[{type:'bot_command',offset:0,length:value.split(' ')[0]!.length}];await bot.handleUpdate(update);}
 const done=()=>vi.waitFor(()=>expect(voiceStore.finish).toHaveBeenCalled());
 async function sendVoice(text:string){speech.transcribe.mockResolvedValue({text,model:'openai/whisper-large-v3-turbo',seconds:1});const count=vi.mocked(voiceStore.finish).mock.calls.length;now+=1100;const update=message(true);await bot.handleUpdate(update);await vi.waitFor(()=>expect(voiceStore.finish).toHaveBeenCalledTimes(count+1));return update;}
 return{bot,agents,registry,rows,voiceStore,store,created,speech,classify,request,normalize,paths,calls,message,sendText,sendVoice,done,advance:(ms:number)=>{now+=ms;},tick:()=>{now+=1100;}};
}
describe('Telegram voice lifecycle with fake Telegram and STT',()=>{
 it('rejects unauthorized/group voice before getFile, storage, download or AI',async()=>{
  const f=fixture();await f.bot.handleUpdate(f.message(true,456));await f.bot.handleUpdate(f.message(true,123,true));expect(f.calls).toEqual([]);expect(f.voiceStore.receive).not.toHaveBeenCalled();expect(f.request).not.toHaveBeenCalled();expect(f.speech.transcribe).not.toHaveBeenCalled();
 });
 it.each(['Jalankan multi check','Hentikan multi check','Restart multi check'])('routes a clear voice directly without approval: %s',async text=>{
  const f=fixture(text);const update=f.message(true);await f.bot.handleUpdate(update);await f.done();
  expect(f.created).toHaveLength(1);const task=f.created[0]!;expect(task.status).toBe('queued');expect(task.approvalId).toBeUndefined();expect(task.payload).toMatchObject({scriptId:'multi-check',inputSource:'voice',voiceMessageId:f.rows[0]!.id});
  expect(f.calls.some(call=>call.method==='editMessageText'&&String(call.payload.text).includes('Transkripsi voice'))).toBe(true);expect(f.calls.some(call=>JSON.stringify(call.payload).includes('ap:'))).toBe(false);expect(f.paths.every(dir=>!existsSync(dir))).toBe(true);
  f.tick();await f.bot.handleUpdate(update);expect(f.created).toHaveLength(1);expect(f.speech.transcribe).toHaveBeenCalledOnce();
 });
 it('keeps negation intact even if the intent model proposes a restart',async()=>{
  const f=fixture('Jangan restart bot login');f.classify.mockResolvedValue({intent:{decision:'action',action:'restart',target:'bot-login'}} as any);await f.bot.handleUpdate(f.message(true));await f.done();expect(f.created).toEqual([]);expect(f.calls.some(call=>String(call.payload.text).includes('Tidak ada tindakan'))).toBe(true);
 });
 it('carries voice identity through a text clarification without generating two tasks',async()=>{
  const f=fixture('Nyalakan');await f.bot.handleUpdate(f.message(true));await f.done();expect(f.created).toHaveLength(0);await f.sendText('project API');await vi.waitFor(()=>expect(f.created).toHaveLength(1));expect(f.created[0]!.payload).toMatchObject({action:'start',scriptId:'api',inputSource:'voice',voiceMessageId:f.rows[0]!.id});
 });
 it('continues action-first voice clarification with a compact spoken target',async()=>{
  const f=fixture();await f.sendVoice('Nyalakan');expect(f.created).toEqual([]);expect(f.calls.some(call=>String(call.payload.text).includes('Script mana yang ingin dijalankan'))).toBe(true);
  await f.sendVoice('multicek');expect(f.created).toHaveLength(1);expect(f.created[0]!.payload).toMatchObject({action:'start',scriptId:'multi-check',voiceMessageId:f.rows[0]!.id});
  expect(f.classify).toHaveBeenLastCalledWith('multicek',expect.objectContaining({clarification:expect.objectContaining({request:'Nyalakan',answer:'multicek',question:expect.stringContaining('Script mana')})}));
 });
 it('asks specifically for the missing action, retaining voice context across repeated target names',async()=>{
  const f=fixture();await f.sendVoice('multicek');expect(f.created).toEqual([]);expect(f.calls.some(call=>String(call.payload.text).includes('Multi check ingin dijalankan'))).toBe(true);
  await f.sendVoice('Multi-check.');expect(f.created).toEqual([]);expect(f.calls.some(call=>String(call.payload.text).includes('klarifikasi direset'))).toBe(false);
  await f.sendVoice('cek status');expect(f.created).toHaveLength(1);expect(f.created[0]!.payload).toMatchObject({action:'status',scriptId:'multi-check',voiceMessageId:f.rows[0]!.id});
 });
 it('resolves a missing action through voice-to-text and text-to-voice without guessing start',async()=>{
  const f=fixture();await f.sendVoice('multicek');await f.sendText('jalankan');await vi.waitFor(()=>expect(f.created).toHaveLength(1));expect(f.created[0]!.payload).toMatchObject({action:'start',scriptId:'multi-check',voiceMessageId:f.rows[0]!.id});
  await f.sendText('multicek');await vi.waitFor(()=>expect(f.classify).toHaveBeenCalledTimes(3));await f.sendVoice('hentikan');expect(f.created).toHaveLength(2);expect(f.created[1]!.payload).toMatchObject({action:'stop',scriptId:'multi-check',voiceMessageId:f.rows[1]!.id});
 });
 it('does not invent an action for a target-only voice even when the LLM proposes start',async()=>{
  const f=fixture();f.classify.mockResolvedValue({intent:{decision:'action',action:'start',target:'multi-check'}} as any);await f.sendVoice('multicek');expect(f.created).toEqual([]);await f.sendVoice('Multi-check.');expect(f.created).toEqual([]);
 });
 it('discards expired or explicitly cancelled clarification instead of applying it to a later voice',async()=>{
  const f=fixture();await f.sendVoice('multicek');f.advance(121000);await f.sendVoice('jalankan');expect(f.created).toEqual([]);
  await f.sendText('/cancelvoice');await f.sendVoice('multicek');expect(f.created).toEqual([]);
 });
 it('refuses old clarification after a registry change between voice messages',async()=>{
  const f=fixture();await f.sendVoice('multicek');f.registry.configRevision='b'.repeat(64);await f.sendVoice('jalankan');expect(f.created).toEqual([]);expect(f.calls.some(call=>String(call.payload.text).includes('registry berubah sejak klarifikasi'))).toBe(true);
 });
 it('does not execute a negative action answer against the previously named script',async()=>{
  const f=fixture();await f.sendVoice('multicek');await f.sendVoice('jangan restart');expect(f.created).toEqual([]);expect(f.calls.some(call=>String(call.payload.text).includes('Tidak ada tindakan'))).toBe(true);
 });
 it('cleans temporary audio and dispatches nothing after provider failure',async()=>{
  const f=fixture();f.speech.transcribe.mockRejectedValue(new Error('private-token-bearing-error'));await f.bot.handleUpdate(f.message(true));await f.done();expect(f.created).toEqual([]);expect(f.paths.every(dir=>!existsSync(dir))).toBe(true);expect(JSON.stringify(f.calls)).not.toContain('private-token-bearing-error');
 });
 it('does not execute a delayed transcript after /cancelvoice, while allowing status commands',async()=>{
  const f=fixture();let resolve!:(value:SpeechResult)=>void;f.speech.transcribe.mockImplementation(()=>new Promise(done=>{resolve=done;}));
  await f.bot.handleUpdate(f.message(true));await vi.waitFor(()=>expect(f.speech.transcribe).toHaveBeenCalled());await f.sendText('/cancelvoice');await f.sendText('/status');
  expect(f.calls.some(call=>String(call.payload.text).includes('Pembatalan voice diminta'))).toBe(true);resolve({text:'Restart bot login',model:'openai/whisper-large-v3-turbo',seconds:1});await f.done();expect(f.created).toEqual([]);expect(f.paths.every(dir=>!existsSync(dir))).toBe(true);
 });
 it('refuses routing when project or registry changes during transcription',async()=>{
  const f=fixture();f.speech.transcribe.mockImplementation(async()=>{f.registry.configRevision='b'.repeat(64);return{text:'Jalankan multi check',model:'openai/whisper-large-v3-turbo',seconds:1};});await f.bot.handleUpdate(f.message(true));await f.done();expect(f.created).toEqual([]);expect(f.calls.some(call=>String(call.payload.text).includes('registry berubah'))).toBe(true);
 });
 it('does not queue a new task while Agent is offline',async()=>{
  const f=fixture();f.agents.disconnect('rdp-01');await f.bot.handleUpdate(f.message(true));await f.done();expect(f.created).toEqual([]);
 });
 it('projects status and usage voice to read-only handlers without the intent model',async()=>{
  const f=fixture('Cek status RDP');await f.bot.handleUpdate(f.message(true));await f.done();expect(f.classify).not.toHaveBeenCalled();expect(f.created).toEqual([]);expect(f.calls.some(call=>String(call.payload.text).includes('rdp-01: online'))).toBe(true);
 });
 it('returns an explicit disabled reply and bounds file metadata before downloading',async()=>{
  const disabled=fixture('',false);await disabled.bot.handleUpdate(disabled.message(true));expect(disabled.request).not.toHaveBeenCalled();expect(disabled.calls[0]?.payload.text).toContain('Voice belum aktif');
  const f=fixture();const update=f.message(true);update.message.voice.duration=301;await f.bot.handleUpdate(update);expect(f.voiceStore.receive).not.toHaveBeenCalled();expect(f.request).not.toHaveBeenCalled();
 });
});
