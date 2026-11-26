import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import { createTelegramBot } from '../apps/controller/src/telegram.js';
import type { UsageView } from '../apps/controller/src/usage.js';

const metrics = { hostname: 'test', platform: 'win32', release: 'server-test', uptimeSeconds: 120, totalMemoryBytes: 1024 ** 3, freeMemoryBytes: 512 * 1024 ** 2 };
afterEach(() => vi.restoreAllMocks());
function fixture() {
  const registry = new AgentRegistry();
  registry.observe('rdp-01', metrics);
  const read = vi.fn(async (_id: string): Promise<UsageView> => ({ agentId: 'rdp-01', cached: false, error: 'NOT_AUTHENTICATED' }));
  const bot = createTelegramBot('123456:fake-token', 123, registry, { read }, { defaultAgentId: 'rdp-01' });
  bot.botInfo = { id: 999, is_bot: true, first_name: 'Test', username: 'remote_test_bot',
    can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
    supports_guest_queries: false, needs_inline_query_location: false, can_connect_to_business: false,
    has_main_web_app: false, has_topics_enabled: false, allows_users_to_create_topics: false,
    has_topic_sidebar: false, can_manage_bots: false, supports_join_request_queries: false };
  const calls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  bot.api.config.use(async (_prev, method, payload) => {
    calls.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: { message_id: 50, date: 0, chat: { id: 123, type: 'private' }, text: 'fake' } } as never;
  });
  let updateId = 0;
  function update(text: string, userId = 123, chatType: 'private' | 'group' = 'private'): Parameters<typeof bot.handleUpdate>[0] {
    return { update_id: ++updateId, message: { message_id: updateId, date: 0,
      from: { id: userId, is_bot: false, first_name: 'Owner' },
      chat: chatType === 'private' ? { id: userId, type: 'private', first_name: 'Owner' } : { id: -10, type: 'group', title: 'Group' },
      text, entities: text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }] : [],
    } };
  }
  return { bot, calls, read, registry, update };
}

describe('Telegram handlers with a fake Bot API (no network or messages sent)', () => {
  it('rejects unauthorized users and groups before any reply or agent request', async () => {
    const f = fixture();
    await f.bot.handleUpdate(f.update('/usage', 456));
    await f.bot.handleUpdate(f.update('/usage', 123, 'group'));
    expect(f.calls).toEqual([]);
    expect(f.read).not.toHaveBeenCalled();
  });
  it('deduplicates updates and throttles repeated commands', async () => {
    const f = fixture();
    const input = f.update('/help');
    await f.bot.handleUpdate(input);
    await f.bot.handleUpdate(input);
    await f.bot.handleUpdate(f.update('/status'));
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.payload.text).toContain('/usage');
  });
  it('shows offline status and retains the last heartbeat time', async () => {
    const f = fixture();
    f.registry.disconnect('rdp-01');
    await f.bot.handleUpdate(f.update('/status'));
    expect(f.calls[0]?.payload.text).toContain('unreachable');
    expect(f.calls[0]?.payload.text).toContain('Terakhir terlihat:');
    expect(f.calls[0]?.payload.text).toContain('Asia/Makassar');
  });
  it('acknowledges usage, then edits the same message with a sanitized error', async () => {
    const f = fixture();
    await f.bot.handleUpdate(f.update('/usage'));
    await vi.waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[0]?.method).toBe('sendMessage');
    expect(f.calls[1]?.method).toBe('editMessageText');
    expect(f.calls[1]?.payload.message_id).toBe(50);
    expect(f.calls[1]?.payload.text).toContain('belum login');
    expect(f.read).toHaveBeenCalledWith('rdp-01');
  });
  it('rejects command arguments that are not a known agent ID', async () => {
    const f = fixture();
    await f.bot.handleUpdate(f.update('/usage rdp-01; whoami'));
    expect(f.read).not.toHaveBeenCalled();
    expect(f.calls[0]?.payload.text).toContain('Agent tidak dikenal');
  });
  it('does not block status requests while a usage request is pending', async () => {
    const f = fixture();
    let complete!: (view: UsageView) => void;
    f.read.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    await f.bot.handleUpdate(f.update('/usage'));
    vi.mocked(Date.now).mockReturnValue(now + 1100);
    await f.bot.handleUpdate(f.update('/status'));
    expect(f.calls.map(call => call.method)).toEqual(['sendMessage', 'sendMessage']);
    complete({ agentId: 'rdp-01', cached: false, error: 'OFFLINE' });
    await vi.waitFor(() => expect(f.calls.at(-1)?.method).toBe('editMessageText'));
  });
});
