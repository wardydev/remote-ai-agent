import{telegramHtml,escapeTelegramHtml}from'./telegram-format.js';
import { InlineKeyboard, type Bot, type Context } from 'grammy';
import { resourceId } from '@remote/protocol';
import type { TaskService } from './tasks.js';
import {kidsTask} from './kids.js';
import { formatTask } from './tasks.js';
import type { TaskRecord } from './task-store.js';

function taskHtml(task:TaskRecord,text:string):string { return task.result?.code==='LOGS'?escapeTelegramHtml(text):telegramHtml(text); }

export function workflowKeyboard(task:TaskRecord):InlineKeyboard|undefined {
  if(task.cancelRequested)return;
  if(task.status==='awaiting_approval'&&task.approvalId)return new InlineKeyboard().text(task.payload.action==='script-run'?'Setujui Eksekusi Script':task.payload.action==='code'?'Setujui & Mulai Coding':task.payload.action==='service-test'?'Setujui Pengujian':task.payload.confirmationRequired?'Konfirmasi '+task.payload.action:'Setujui Verifikasi',`ap:${task.approvalId}:yes`).text('Tolak',`ap:${task.approvalId}:no`);
  if(task.status==='completed'&&task.result?.code==='SCRIPT_PLAN_READY')return new InlineKeyboard().text('Tinjau Eksekusi Script',`sr:${task.id}`);
  if(task.status==='completed'&&task.result?.code==='CHANGE_APPLIED')return new InlineKeyboard().text('Tinjau Pemulihan Kode',`wf:${task.id}:rollback`);
  if(task.status==='completed'&&task.result?.code==='PLAN_READY')return new InlineKeyboard().text('Tinjau approval coding',`wf:${task.id}:code`);
  if(task.status==='completed'&&task.result?.code==='CODE_READY')return new InlineKeyboard().text('Siapkan pengujian worktree',`wf:${task.id}:verify`).text('Terapkan (proses harus berhenti)',`wf:${task.id}:apply`).row().text('Tinjau Buang Worktree',`wf:${task.id}:discard`);
}
export function detailKeyboard(task:TaskRecord):InlineKeyboard {const keyboard=workflowKeyboard(task);return (keyboard?keyboard.row():new InlineKeyboard()).text('Detail',`dt:${task.id}`);}
export async function replyTask(ctx: Context,task: TaskRecord,tasks: TaskService): Promise<void> {
  const keyboard = detailKeyboard(task);
  const message = await ctx.reply(taskHtml(task,kidsTask(task)+(tasks.memoryHealthy===false?'\nDad, konteks percakapan belum tersimpan. Periksa migrasi/koneksi MySQL; jangan mengandalkan konteks lama.':'')),{ parse_mode:'HTML',reply_markup: keyboard });
  await tasks.store.notifyTarget(task.id,String(ctx.from!.id),String(ctx.chat!.id),message.message_id);
}

export function installTaskCommands(bot: Bot, tasks?: TaskService): void {
  bot.callbackQuery(/^dt:([a-f0-9-]{36})$/i,async ctx=>{
    const task=await tasks?.store.get(ctx.match[1]!,String(ctx.from.id));await ctx.answerCallbackQuery();if(task)await ctx.reply(formatTask(task),{reply_markup:detailKeyboard(task)});
  });
  bot.command('tasks', async ctx => {
    if (!tasks) { await ctx.reply('Task persistence belum diaktifkan pada Controller.'); return; }
    try {
      const actor = String(ctx.from!.id);
      const id = ctx.match.trim();
      if (id && !/^[a-f0-9-]{36}$/i.test(id)) { await ctx.reply('Gunakan /tasks atau /tasks <task-id>.'); return; }
      const records = id ? [await tasks.store.get(id,actor)].filter(value => !!value) : await tasks.store.list(actor);
      await ctx.reply(records.length ? records.map(record => id ? formatTask(record) : `${record.id}\n${record.payload.action} ${record.payload.projectId}/${record.payload.scriptId}: ${record.status}`).join('\n\n').slice(0,4000) : 'Belum ada task atau task tidak ditemukan.');
    } catch { await ctx.reply('Histori task sementara tidak tersedia.'); }
  });
  bot.command('scripts', async ctx => {
    if (!tasks) { await ctx.reply('Script control belum diaktifkan pada Controller.'); return; }
    if (ctx.match.trim()) return submit(ctx,'status',ctx.match.trim());
    try {
      const registry = await tasks.store.scripts(tasks.agentId);
      await ctx.reply(registry ? [`${tasks.agentId}: ${tasks.online() ? 'online' : 'unreachable — registry terakhir'}`,
        `Revisi: ${registry.configRevision.slice(0,12)}`,
        ...registry.projects.flatMap(project => project.scripts.map(script => `${project.id}/${script.id}${script.name ? ' — '+script.name : ''} (${script.enabled === false ? 'nonaktif' : script.type})`)),
        'Status proses: /scripts <project>/<script>',
      ].join('\n').slice(0,4000) : 'Registry belum diterima dari Agent.');
    } catch { await ctx.reply('Registry sementara tidak tersedia.'); }
  });
  async function submit(ctx: Context, action: 'start' | 'stop' | 'restart' | 'status' | 'logs', input: string) {
    if (!tasks) { await ctx.reply('Script control belum diaktifkan pada Controller.'); return; }
    const parts = input.split(/\s+/);
    const target = parts[0]?.split('/') ?? [];
    const lines = action === 'logs' && parts[1] ? Number(parts[1]) : 50;
    if (target.length !== 2 || !target.every(value => resourceId.safeParse(value).success)
      || parts.length > (action === 'logs' ? 2 : 1) || !Number.isInteger(lines) || lines < 1 || lines > 100) {
      await ctx.reply(`Gunakan /${action === 'start' ? 'run' : action === 'status' ? 'scripts' : action} <project>/<script>${action === 'logs' ? ' [1-100]' : ''}.`); return;
    }
    try {
      const actor = String(ctx.from!.id);
      const task = await tasks.submit(actor,action,target[0]!,target[1]!,lines,ctx.update.update_id);
      await replyTask(ctx,task,tasks);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      await ctx.reply(code === 'AGENT_OFFLINE' ? 'Agent offline atau script control belum aktif. Tidak ada task baru dijadwalkan.'
        : code === 'UNKNOWN_SCRIPT' || code === 'REGISTRY_CHANGED' ? 'Target atau revisi registry tidak cocok. Periksa /scripts.' : 'Task belum dapat diproses. Periksa /tasks sebelum mencoba ulang.');
    }
  }
  for (const [command,action] of [['run','start'],['stop','stop'],['restart','restart'],['logs','logs']] as const) {
    bot.command(command, ctx => submit(ctx,action,ctx.match.trim()));
  }
  bot.callbackQuery(/^sr:([a-f0-9-]{36})$/i,async ctx=>{
    if(!tasks){await ctx.answerCallbackQuery({text:'Script execution belum aktif.'});return;}
    try{const task=await tasks.prepareScriptRun(String(ctx.from.id),ctx.match[1]!);await ctx.answerCallbackQuery({text:'Tinjau command dan dampak, lalu setujui.'});await replyTask(ctx,task,tasks);}
    catch{await ctx.answerCallbackQuery({text:'Rencana tidak valid, sudah kedaluwarsa, atau Agent belum siap.'});}
  });
  bot.callbackQuery(/^wf:([a-f0-9-]{36}):(code|verify|discard|apply|rollback)$/i,async ctx=>{
    if(!tasks){await ctx.answerCallbackQuery({text:'Workflow belum aktif.'});return;}
    try{const task=await tasks.prepareWorkflow(String(ctx.from.id),ctx.match[1]!,ctx.match[2] as 'code'|'verify'|'discard'|'apply'|'rollback',String(ctx.update.update_id));await ctx.answerCallbackQuery({text:'Tinjau rencana dan setujui task berikut.'});await replyTask(ctx,task,tasks);}
    catch{await ctx.answerCallbackQuery({text:'Rencana belum tersedia, kedaluwarsa, registry berubah, atau Agent belum siap.'});}
  });
  bot.callbackQuery(/^ap:([a-f0-9-]{36}):(yes|no)$/i, async ctx => {
    if (!tasks) { await ctx.answerCallbackQuery({ text: 'Task persistence belum aktif.' }); return; }
    try {
      const task = await tasks.approve(ctx.match[1]!,String(ctx.from.id),ctx.match[2] === 'yes');
      await ctx.answerCallbackQuery({ text: task ? `Task: ${task.status}` : 'Approval kedaluwarsa atau sudah digunakan.' });
      if (task) await ctx.editMessageText(taskHtml(task,kidsTask(task)), { parse_mode:'HTML',reply_markup: detailKeyboard(task) });
    } catch { await ctx.answerCallbackQuery({ text: 'Approval belum diproses. Periksa koneksi Agent dan /tasks.' }); }
  });
}

export async function deliverTaskNotifications(bot: Bot, tasks: TaskService, ownerId: number): Promise<void> {
  for (const task of await tasks.store.notifications()) {
    if (task.actorId !== String(ownerId) || task.notifyChatId !== String(ownerId)) {
      await tasks.store.notified(task.id,task.version); // Do not deliver to a revoked/mismatched owner.
      continue;
    }
    try {
      await bot.api.editMessageText(task.notifyChatId!,task.notifyMessageId!,taskHtml(task,await tasks.telegramText(task)), { parse_mode:'HTML',reply_markup: detailKeyboard(task) });
      await tasks.store.notified(task.id,task.version);
    } catch (error) {
      // A successful prior delivery whose DB acknowledgement failed is safe to
      // repeat. Telegram returns this specific error for identical text.
      if (error && typeof error === 'object' && 'description' in error && typeof error.description === 'string'
        && error.description.includes('message is not modified')) await tasks.store.notified(task.id,task.version);
      // Other delivery failures leave the durable notification pending.
    }
  }
}
