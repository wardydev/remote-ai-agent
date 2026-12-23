import{FallbackLoopModel}from'./loop-fallback.js';
import{FileLoopLogs}from'./loop-logs.js';
import{AgentLoop}from'./agent-loop.js';
import{MySqlLoopStore}from'./loop-store.js';
import{DeepInfraLoopModel}from'./loop-model.js';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { controllerConfigSchema } from './config.js';
import { createController } from './server.js';
import { createTelegramBot, telegramCommands } from './telegram.js';
import { createDatabase, verifyDatabase } from './database.js';
import { MySqlTaskStore } from './task-store.js';
import {deepInfraSummary} from './kids.js';
import { deliverTaskNotifications } from './task-telegram.js';
import { DeepInfraSpeech } from './speech.js';
import { cleanupVoiceTemporaryFiles } from './voice.js';
import { DeepInfraIntent } from './intent.js';

loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('../../../.env', import.meta.url)) });
const parsed = controllerConfigSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid configuration fields:', parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  process.exit(1);
}
const config = parsed.data;
const database = config.TASKS_ENABLED === 'true' ? createDatabase() : undefined;
const taskStore = database ? new MySqlTaskStore(database) : undefined;
try { if (database) { await verifyDatabase(database); await taskStore!.recover(config.AGENT_ID,true); } }
catch { console.error('Task database unavailable. Run db:migrate/db:verify from local terminal. No tasks executed.'); await database?.end(); process.exit(1); }
if(config.VOICE_ENABLED==='true'&&taskStore){try{await cleanupVoiceTemporaryFiles();await taskStore.voice.recover(config.AGENT_ID);await taskStore.voice.prune(config.VOICE_RETENTION_DAYS,config.AGENT_ID);}catch{console.error('Voice storage/cleanup unavailable. No audio was processed.');await database?.end();process.exit(1);}}
const { app, registry, usage, tasks,inspection,credentials } = createController(config,taskStore);
const secrets = Object.entries(process.env).filter(([key]) => /TOKEN|PASSWORD|SECRET|API_KEY/i.test(key)).map(([,value]) => value ?? '');
if(tasks&&config.DEEPINFRA_API_KEY)tasks.summarizer=deepInfraSummary(config.DEEPINFRA_API_KEY,config.DEEPINFRA_INTENT_MODEL,secrets);
const intent = config.DEEPINFRA_INTENT_ENABLED === 'true' ? new DeepInfraIntent(config.DEEPINFRA_API_KEY!,config.DEEPINFRA_INTENT_MODEL,fetch,secrets) : undefined;
const loopStore=database?new MySqlLoopStore(database):undefined;
if(loopStore&&config.TELEGRAM_OWNER_ID)await loopStore.recover(config.AGENT_ID,config.TELEGRAM_OWNER_ID);
const loopLogs=new FileLoopLogs(config.AGENT_LOOP_LOG_DIR??fileURLToPath(new URL('../../../logs/agent-loop/',import.meta.url)),config.AGENT_LOOP_LOG_RETENTION_DAYS,secrets,()=>app.log.warn('Agent loop TXT logging unavailable; task execution is not retried.'),65536,1000,[config.DEEPINFRA_INTENT_MODEL,config.AGENT_LOOP_FALLBACK_MODEL]);
const primaryLoopModel=config.DEEPINFRA_API_KEY?new DeepInfraLoopModel(config.DEEPINFRA_API_KEY,config.DEEPINFRA_INTENT_MODEL,secrets):undefined;
const loopModel=primaryLoopModel&&config.AGENT_LOOP_FALLBACK_ENABLED==='true'?new FallbackLoopModel({name:config.DEEPINFRA_INTENT_MODEL,client:primaryLoopModel,timeoutMs:25000},{name:config.AGENT_LOOP_FALLBACK_MODEL,client:new DeepInfraLoopModel(config.DEEPINFRA_API_KEY!,config.AGENT_LOOP_FALLBACK_MODEL,secrets),timeoutMs:25000}):primaryLoopModel;
const loop=tasks&&inspection&&loopStore&&config.AGENT_LOOP_ENABLED!=='false'&&config.DEEPINFRA_API_KEY&&(config.AGENT_LOOP_ENABLED==='true'||config.DEEPINFRA_INTENT_ENABLED==='true')?new AgentLoop(tasks,inspection,loopModel!,loopStore,secrets,loopLogs):undefined;
const bot = config.TELEGRAM_ENABLED === 'true'
  ? createTelegramBot(config.TELEGRAM_BOT_TOKEN!, Number(config.TELEGRAM_OWNER_ID), registry, usage,
    { ...(config.MINI_APP_ENABLED==='true'&&config.MINI_APP_URL?{miniAppUrl:config.MINI_APP_URL,projectAgentIds:[config.AGENT_ID,...Object.keys(JSON.parse(config.AGENT_CREDENTIALS))]}:{}),defaultAgentId: config.AGENT_ID, timezone: config.DISPLAY_TIMEZONE, tasks,credentials,intent,loop,defaultProjectId: config.DEFAULT_PROJECT_ID,model: config.DEEPINFRA_INTENT_MODEL,secrets,...(config.VOICE_ENABLED==='true'&&taskStore?{voice:{speech:new DeepInfraSpeech(config.DEEPINFRA_API_KEY!,config.VOICE_STT_MODEL,fetch,config.VOICE_STT_FALLBACK==='true'),store:taskStore.voice,maxSeconds:config.VOICE_MAX_SECONDS,maxBytes:config.VOICE_MAX_BYTES,converter:config.VOICE_CONVERTER_EXECUTABLE,secrets}}:{}) }) : undefined;
const voiceMaintenance=setInterval(()=>{if(config.VOICE_ENABLED==='true')void Promise.all([cleanupVoiceTemporaryFiles(),taskStore?.voice.prune(config.VOICE_RETENTION_DAYS,config.AGENT_ID)]).catch(()=>app.log.warn('Voice retention cleanup pending'));},3600000);voiceMaintenance.unref();
let notifying = false;
const notificationTimer = setInterval(() => {
  if (!bot?.isRunning() || !tasks || notifying) return;
  notifying = true;
  void deliverTaskNotifications(bot,tasks,Number(config.TELEGRAM_OWNER_ID)).catch(() => app.log.warn('Task notification polling failed'))
    .finally(() => { notifying = false; });
},5000);
notificationTimer.unref();
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(notificationTimer);clearInterval(voiceMaintenance);
  await loop?.close();
  if (bot?.isRunning()) await bot.stop();await bot?.closeInputs();
  await app.close();
  await database?.end();
}
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
try {
  await app.listen({ host: config.CONTROLLER_HOST, port: config.CONTROLLER_PORT });
  if (bot) {
    void bot.start({ allowed_updates: ['message','callback_query'], onStart: async () => {
      app.log.info('Telegram polling active');
      try { await bot.api.setMyCommands(telegramCommands, { scope: { type: 'all_private_chats' } }); }
      catch { app.log.warn('Telegram command menu could not be updated; commands remain available'); }
      if(config.MINI_APP_ENABLED==='true'&&config.MINI_APP_URL)try{await bot.api.setChatMenuButton({chat_id:Number(config.TELEGRAM_OWNER_ID),menu_button:{type:'web_app',text:'Open Kids',web_app:{url:config.MINI_APP_URL}}});}catch{app.log.warn('Mini App menu could not be updated');}
    } })
      .catch(async () => {
        app.log.error('Telegram polling stopped; verify connectivity and credentials');
        process.exitCode = 1;
        await stop();
      });
  }
} catch {
  app.log.error('Controller failed to start; verify port and configuration');
  process.exitCode = 1;
  await stop();
}
