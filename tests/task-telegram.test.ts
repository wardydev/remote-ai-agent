import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import { createTelegramBot } from '../apps/controller/src/telegram.js';
import type { TaskService } from '../apps/controller/src/tasks.js';
import type { TaskRecord } from '../apps/controller/src/task-store.js';
import { deliverTaskNotifications } from '../apps/controller/src/task-telegram.js';

function fixture() {
  const task: TaskRecord = { id: randomUUID(),actorId: '123',agentId: 'rdp-01',status: 'awaiting_approval',sequence: 0,version: 1,
    expiresAt: Date.now()+120_000,approvalId: randomUUID(),payload: { action: 'stop',projectId: 'poc',scriptId: 'dummy',configRevision: 'a'.repeat(64),lines: 50 } };
  const service = { agentId: 'rdp-01',online: vi.fn(() => true),submit: vi.fn(async () => task),approve: vi.fn(async () => ({ ...task,status: 'queued' })),
    store: { notifyTarget: vi.fn(async () => {}),list: vi.fn(async () => [task]),get: vi.fn(async () => task),scripts: vi.fn(async () => undefined) } };
  const bot = createTelegramBot('123456:fake-token',123,new AgentRegistry(),{ read: vi.fn() },{ defaultAgentId: 'rdp-01',tasks: service as unknown as TaskService });
  bot.botInfo = { id: 999,is_bot: true,first_name: 'Test',username: 'test_bot',can_join_groups: false,can_read_all_group_messages: false,
    supports_inline_queries: false,supports_guest_queries: false,needs_inline_query_location: false,can_connect_to_business: false,has_main_web_app: false,
    has_topics_enabled: false,allows_users_to_create_topics: false,has_topic_sidebar: false,can_manage_bots: false,supports_join_request_queries: false };
  const calls: Array<{ method: string; payload: Record<string,unknown> }> = [];
  bot.api.config.use(async (_prev,method,payload) => {
    calls.push({ method,payload: payload as Record<string,unknown> });
    return { ok: true,result: { message_id: 55,date: 0,chat: { id: 123,type: 'private' } } } as never;
  });
  function message(text: string,userId = 123): Parameters<typeof bot.handleUpdate>[0] {
    return { update_id: 500,message: { message_id: 5,date: 0,from: { id: userId,is_bot: false,first_name: 'Owner' },
      chat: { id: userId,type: 'private',first_name: 'Owner' },text,entities: [{ type: 'bot_command',offset: 0,length: text.split(' ')[0]!.length }] } };
  }
  function callback(userId: number): Parameters<typeof bot.handleUpdate>[0] {
    return { update_id: 501,callback_query: { id: 'callback',chat_instance: 'test',from: { id: userId,is_bot: false,first_name: 'Owner' },
      data: `ap:${task.approvalId}:yes`,message: { message_id: 55,date: 1,chat: { id: 123,type: 'private',first_name: 'Owner' } } } };
  }
  return { bot,service,calls,task,message,callback };
}
describe('task Telegram commands with fake delivery', () => {
  it('requests stop approval bound to a durable task and stores the delivery target', async () => {
    const f = fixture(); await f.bot.handleUpdate(f.message('/stop poc/dummy'));
    expect(f.service.submit).toHaveBeenCalledWith('123','stop','poc','dummy',50,500);
    expect(JSON.stringify(f.calls[0]?.payload.reply_markup)).toContain(`ap:${f.task.approvalId}:yes`);
    expect(f.service.store.notifyTarget).toHaveBeenCalledWith(f.task.id,'123','123',55);
  });
  it('does not route shell-like or malformed arguments to the task service', async () => {
    const f = fixture(); await f.bot.handleUpdate(f.message('/run poc/dummy; whoami'));
    expect(f.service.submit).not.toHaveBeenCalled();
  });
  it('limits log output requests to 100 lines', async () => {
    const f = fixture(); await f.bot.handleUpdate(f.message('/logs poc/dummy 101'));
    expect(f.service.submit).not.toHaveBeenCalled();
  });
  it('ignores approval callbacks from another user', async () => {
    const f = fixture(); await f.bot.handleUpdate(f.callback(456));
    expect(f.service.approve).not.toHaveBeenCalled(); expect(f.calls).toEqual([]);
  });
  it('accepts the owner callback, removes the buttons, and scopes history to the owner', async () => {
    let f = fixture(); await f.bot.handleUpdate(f.callback(123));
    expect(f.service.approve).toHaveBeenCalledWith(f.task.approvalId,'123',true);
    expect(f.calls.map(call => call.method)).toEqual(['answerCallbackQuery','editMessageText']);
    f = fixture(); await f.bot.handleUpdate(f.message('/tasks'));
    expect(f.service.store.list).toHaveBeenCalledWith('123');
  });
  it('does not deliver historical notifications to a revoked owner', async () => {
    const f = fixture();
    const notified = vi.fn(async () => {});
    const service = { store: { notifications: vi.fn(async () => [{ ...f.task,notifyChatId: '123',notifyMessageId: 55 }]),notified } };
    await deliverTaskNotifications(f.bot,service as unknown as TaskService,456);
    expect(f.calls).toEqual([]);
    expect(notified).toHaveBeenCalledWith(f.task.id,f.task.version);
  });
});
