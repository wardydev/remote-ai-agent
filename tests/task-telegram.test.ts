import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import { createTelegramBot } from '../apps/controller/src/telegram.js';
import type { TaskService } from '../apps/controller/src/tasks.js';
import type { TaskRecord } from '../apps/controller/src/task-store.js';
import { deliverTaskNotifications } from '../apps/controller/src/task-telegram.js';
import type {AgentLoop} from '../apps/controller/src/agent-loop.js';
import type { IntentProvider } from '../apps/controller/src/intent.js';
afterEach(() => vi.restoreAllMocks());

function fixture(intent?: IntentProvider,loop?:AgentLoop) {
  const task: TaskRecord = { id: randomUUID(),actorId: '123',agentId: 'rdp-01',status: 'queued',sequence: 0,version: 1,
    expiresAt: Date.now()+120_000,approvalId: randomUUID(),payload: { action: 'stop',projectId: 'poc',scriptId: 'dummy',configRevision: 'a'.repeat(64),lines: 50 } };
  const service = { agentId: 'rdp-01',online: vi.fn(() => true),submit: vi.fn(async () => task),approve: vi.fn(async () => ({ ...task,status: 'queued' })),
    scriptPlan:vi.fn(async()=>({...task,payload:{...task.payload,action:'script-plan' as const}})),prepareScriptRun:vi.fn(async()=>({...task,payload:{...task.payload,action:'script-run' as const},status:'awaiting_approval' as const})),scriptGuide:vi.fn(),holdCoding:vi.fn(async()=>1),approveCoding:vi.fn(async()=>({...task,status:'queued'})),store: { linkResultMessage:vi.fn(async()=>{}),notifyTarget: vi.fn(async () => {}),list: vi.fn(async () => [task]),get: vi.fn(async () => task),scripts: vi.fn(async () => ({ configRevision: 'a'.repeat(64),projects: [{ id: 'bot-check',name: 'Bot',analysisEnabled: true,scripts: [{ id: 'api',role: 'api',type: 'long-running' },{ id: 'bot-login',role: 'bot-login',type: 'long-running' }] }] })),cancel: vi.fn(async () => true),useProject: vi.fn(async () => {}) } };
  const bot = createTelegramBot('123456:fake-token',123,new AgentRegistry(),{ read: vi.fn() },{ defaultAgentId: 'rdp-01',defaultProjectId: 'bot-check',intent,loop,tasks: service as unknown as TaskService });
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
function sequence(f: ReturnType<typeof fixture>) {
  let offset = 0; let id = 1000; const now = Date.now.bind(Date);
  vi.spyOn(Date,'now').mockImplementation(() => now()+offset);
  return async (text: string) => {
    offset += 1500; const update = f.message(text); update.update_id = ++id;
    if (update.message && !text.startsWith('/')) delete update.message.entities;
    await f.bot.handleUpdate(update); await new Promise(resolve => setImmediate(resolve));
  };
}
describe('task Telegram commands with fake delivery', () => {
  it('routes natural discussion through the loop and edits one progress message',async()=>{
    const run=vi.fn(async(_input:unknown,progress:(label:string)=>Promise<void>)=>{await progress('Mencari file…');return{text:'Dad, pattern Semrush perlu diuji.'};});
    const f=fixture(undefined,{run} as unknown as AgentLoop);const send=sequence(f);await send('analisis kenapa semrush error');
    expect(run).toHaveBeenCalledOnce();expect(run.mock.calls[0]?.[0]).toMatchObject({project:'bot-check',text:'analisis kenapa semrush error'});
    expect(f.calls.filter(call=>call.method==='sendMessage')).toHaveLength(1);expect(f.calls.at(-1)?.payload.text).toContain('pattern Semrush');expect(f.service.submit).not.toHaveBeenCalled();
  });
  it('uses HTML for final edits and fallback sends without exposing Markdown or trusting source HTML',async()=>{
    const run=vi.fn(async()=>({text:'Dad, **Status:** `bot-login`\n* Log berisi <script> & teks.'}));const f=fixture(undefined,{run} as unknown as AgentLoop);
    await sequence(f)('cek log bot login');const final=f.calls.at(-1)!;expect(final.payload.parse_mode).toBe('HTML');expect(final.payload.text).toContain('<b>Status:</b> <code>bot-login</code>');expect(final.payload.text).toContain('• Log berisi &lt;script&gt; &amp; teks.');expect(final.payload.text).not.toContain('**');
    const g=fixture(undefined,{run} as unknown as AgentLoop);g.bot.api.config.use(async(prev,method,payload,signal)=>{if(method==='editMessageText')throw new Error('delivery unavailable');return prev(method,payload,signal);});
    await sequence(g)('cek log bot login');expect(g.calls.at(-1)?.method).toBe('sendMessage');expect(g.calls.at(-1)?.payload.parse_mode).toBe('HTML');
  });
  it('links a completed read result for reply context without replacing the concise answer via notifications',async()=>{
    const run=vi.fn();const f=fixture(undefined,{run} as unknown as AgentLoop);run.mockResolvedValue({text:'Dad, Semrush perlu diperiksa.',task:{...f.task,status:'completed'}});
    await sequence(f)('cek log multi check');expect(f.service.store.linkResultMessage).toHaveBeenCalledWith(f.task.id,'123','123',55,f.task.version);expect(f.service.store.notifyTarget).not.toHaveBeenCalled();
  });
  it('holds coding before invoking the loop, even when natural routing is enabled',async()=>{
    const run=vi.fn();const f=fixture(undefined,{run} as unknown as AgentLoop);await sequence(f)('jangan koding dulu');
    expect(f.service.holdCoding).toHaveBeenCalledWith('123');expect(run).not.toHaveBeenCalled();
  });
  it('continues investigation through the loop after applying an explicit coding hold',async()=>{
    const run=vi.fn(async()=>({text:'Dad, Kids periksa Semrush tanpa edit.'}));const f=fixture(undefined,{run} as unknown as AgentLoop);
    await sequence(f)('analisis error semrush, jangan koding dulu');expect(f.service.holdCoding).toHaveBeenCalledWith('123');expect(run).toHaveBeenCalledOnce();expect(f.service.submit).not.toHaveBeenCalled();
  });
  it('routes explicit gas koding to the approved workflow without intent or a generic shell command',async()=>{
    const intent={classify:vi.fn()};const f=fixture(intent as unknown as IntentProvider);const send=sequence(f);
    await send('GAS KODING');expect(f.service.approveCoding).toHaveBeenCalledWith('123','bot-check',expect.any(String),undefined,undefined);expect(intent.classify).not.toHaveBeenCalled();expect(f.service.submit).not.toHaveBeenCalled();
  });
  it.each(['jangan koding dulu','jangan gas koding','gas koding?','kalau saya bilang gas koding nanti'])('does not approve hypothetical, negated or interrogative consent: %s',async text=>{
    const f=fixture();await sequence(f)(text);expect(f.service.approveCoding).not.toHaveBeenCalled();
    if(text==='jangan koding dulu')expect(f.service.holdCoding).toHaveBeenCalledWith('123');
  });
  it('blocks old coding context and still plans a concrete issue in a read-only request',async()=>{
    const f=fixture();await sequence(f)('coba perbaiki timeout service api, jangan koding dulu');expect(f.service.holdCoding).toHaveBeenCalledOnce();expect(f.service.approveCoding).not.toHaveBeenCalled();expect(f.service.submit).toHaveBeenCalledWith('123','plan','bot-check','api',50,expect.any(Number),expect.stringContaining('timeout'));
  });
  it('searches a script through read-only planning, and prepares ID execution without approving it',async()=>{
    const f=fixture();const send=sequence(f);
    await send('/codex bot-check/api cari update-canva-login.js dan jelaskan cara pakainya, jangan jalankan dulu');expect(f.service.scriptPlan).toHaveBeenLastCalledWith('123','bot-check','api',expect.objectContaining({prepare:false,entrypoint:'update-canva-login.js'}),expect.any(String),expect.any(String),undefined);expect(f.service.submit).not.toHaveBeenCalled();
    await send('Jalankan update-canva-login.js untuk ID 1 2 3');expect(f.service.scriptPlan).toHaveBeenLastCalledWith('123','bot-check','api',expect.objectContaining({prepare:true,ids:['1','2','3']}),expect.any(String),expect.any(String),undefined);expect(f.service.approve).not.toHaveBeenCalled();expect(f.service.prepareScriptRun).not.toHaveBeenCalled();
  });
  it('keeps a question about status detection in code as analysis rather than process status',async()=>{
    const f=fixture();await sequence(f)('/codex bot-check/api cek cara pengecekan patter status bot check chatgpt');expect(f.service.submit).toHaveBeenCalledWith('123','analyze','bot-check','api',50,expect.any(Number),expect.stringContaining('patter status'));
  });
  it('does not silently cross the selected project, even with an explicit other-project command',async()=>{
    const f=fixture();Object.assign(f.service.store,{activeProject:vi.fn(async()=> 'bot-check')});await sequence(f)('/codex other/api jelaskan source');expect(f.service.submit).not.toHaveBeenCalled();expect(f.calls.at(-1)?.payload.text).toContain('tidak berpindah project');
  });
  it('accepts the Kids prefix and keeps a follow-up on the last discussed service in the selected project',async()=>{
    const f=fixture();const target=vi.fn(async()=> 'bot-login');Object.assign(f.service.store,{activeProject:vi.fn(async()=> 'bot-check'),discussionTarget:target});await sequence(f)('Kids, kenapa bisa begitu?');expect(target).toHaveBeenCalledWith('123','rdp-01','bot-check');expect(f.service.submit).toHaveBeenCalledWith('123','analyze','bot-check','bot-login',50,expect.any(Number),'kenapa bisa begitu?');
  });
  it('offers compact project-selection callbacks and persists the chosen project',async()=>{
    const f=fixture();await f.bot.handleUpdate(f.message('/projects'));const keyboard=f.calls[0]?.payload.reply_markup as {inline_keyboard:Array<Array<{callback_data:string}>>};const data=keyboard.inline_keyboard[0]![0]!.callback_data;expect(data.length).toBeLessThanOrEqual(64);
    const callback=f.callback(123);callback.callback_query!.data=data;await f.bot.handleUpdate(callback);expect(f.service.store.useProject).toHaveBeenCalledWith('123','rdp-01','bot-check');
  });
  it('queues stop immediately and stores the delivery target', async () => {
    const f = fixture(); await f.bot.handleUpdate(f.message('/stop poc/dummy'));
    expect(f.service.submit).toHaveBeenCalledWith('123','stop','poc','dummy',50,500);
    expect(JSON.stringify(f.calls[0]?.payload.reply_markup)).toContain('Detail');expect(JSON.stringify(f.calls[0]?.payload.reply_markup)).not.toContain('ap:');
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
  it('renders asynchronous task summaries with HTML while escaping source content',async()=>{
    const f=fixture();const result={...f.task,status:'completed' as const,result:{code:'ANALYSIS_COMPLETED' as const,text:'report'},notifyChatId:'123',notifyMessageId:55};
    const service={store:{notifications:vi.fn(async()=>[result]),notified:vi.fn(async()=>{})},telegramText:vi.fn(async()=> 'Already checked, Dad. **Temuan:** `api` <unsafe> & hasil.')};
    await deliverTaskNotifications(f.bot,service as unknown as TaskService,123);expect(f.calls[0]?.payload.parse_mode).toBe('HTML');expect(f.calls[0]?.payload.text).toContain('<b>Temuan:</b> <code>api</code> &lt;unsafe&gt; &amp; hasil.');expect(service.store.notified).toHaveBeenCalledWith(result.id,result.version);
  });
  it('bypasses intent for direct Codex questions and scopes the task to the registered target',async () => {
    const classify = vi.fn(); const f = fixture({ classify });
    await f.bot.handleUpdate(f.message('/codex bot-check/bot-login kenapa timeout?'));
    expect(classify).not.toHaveBeenCalled();
    expect(f.service.submit).toHaveBeenCalledWith('123','analyze','bot-check','bot-login',50,500,'kenapa timeout?');
  });
  it('routes natural language to a registered API action and retains durable task delivery',async () => {
    const classify = vi.fn(async () => ({ intent: { decision: 'action' as const,action: 'stop' as const,target: 'project' as const } }));
    const f = fixture({ classify }); const update = f.message('matikan projek'); if (update.message) delete update.message.entities;
    await f.bot.handleUpdate(update); await vi.waitFor(() => expect(f.service.submit).toHaveBeenCalled());
    expect(f.service.submit).toHaveBeenCalledWith('123','stop','bot-check','api',50,500,undefined);
    expect(f.calls.some(call => String(JSON.stringify(call.payload.reply_markup)).includes('ap:'))).toBe(false);
  });
  it('does not schedule an ambiguous intent or accept natural language from a different user',async () => {
    const classify = vi.fn<IntentProvider['classify']>(async () => ({ intent: { decision: 'clarify',action: null,target: null } }));
    let f = fixture({ classify }); let update = f.message('nyalakan'); if (update.message) delete update.message.entities;
    await f.bot.handleUpdate(update); await vi.waitFor(() => expect(f.calls.length).toBe(2)); expect(f.service.submit).not.toHaveBeenCalled();
    classify.mockClear(); f = fixture({ classify }); update = f.message('matikan projek',456); if (update.message) delete update.message.entities;
    await f.bot.handleUpdate(update); expect(classify).not.toHaveBeenCalled(); expect(f.service.submit).not.toHaveBeenCalled();
  });
  it('persists owner cancellation without creating a worker stop task',async () => {
    const f = fixture(); await f.bot.handleUpdate(f.message(`/cancel ${f.task.id}`));
    expect(f.service.store.cancel).toHaveBeenCalledWith(f.task.id,'123'); expect(f.service.submit).not.toHaveBeenCalled();
  });
  it('handles the reported API-only sentence even if the model returns clarify',async () => {
    const classify = vi.fn<IntentProvider['classify']>(async () => ({ intent: { decision: 'clarify',action: null,target: null } }));
    const f = fixture({ classify }); await sequence(f)('Nyalakan API projek bot-check saja, jangan jalankan bot login PHP.');
    expect(f.service.submit).toHaveBeenCalledWith('123','start','bot-check','api',50,1001,undefined);
    expect(f.calls.some(call => String(call.payload.text).startsWith('Mohon perjelas'))).toBe(false);
  });
  it('resolves project API as the answer to a missing-target request without recursive context',async () => {
    const classify = vi.fn<IntentProvider['classify']>(async () => ({ intent: { decision: 'clarify',action: null,target: null } }));
    const f = fixture({ classify }); const send = sequence(f);
    await send('nyalakan'); expect(f.service.submit).not.toHaveBeenCalled();
    await send('project API');
    expect(f.service.submit).toHaveBeenCalledExactlyOnceWith('123','start','bot-check','api',50,1002,undefined);
    expect(classify).toHaveBeenLastCalledWith('project API',expect.objectContaining({ clarification: expect.objectContaining({ request: 'nyalakan',answer: 'project API',question:expect.stringContaining('Script mana') }) }));
  });
  it('resets after two unresolved clarifications and cancellation clears the saved request',async () => {
    const classify = vi.fn<IntentProvider['classify']>(async () => ({ intent: { decision: 'clarify',action: null,target: null } }));
    const f = fixture({ classify }); const send = sequence(f);
    await send('tolong'); await send('yang itu');
    expect(f.calls.some(call => String(call.payload.text).includes('klarifikasi direset'))).toBe(true);
    await send('project API'); expect(classify.mock.calls[2]?.[1]).not.toHaveProperty('clarification');
    await send('batal'); await send('project API'); expect(classify.mock.calls[3]?.[1]).not.toHaveProperty('clarification'); expect(f.service.submit).not.toHaveBeenCalled();
  });
  it('checks the API directly for the reported @codex status question even when analysis is disabled',async () => {
    const classify = vi.fn(); const f = fixture({ classify });
    f.service.store.scripts.mockImplementation(async () => ({ configRevision: 'a'.repeat(64),projects: [{ id: 'bot-check',name: 'Bot',analysisEnabled: false,scripts: [{ id: 'api',role: 'api',type: 'long-running' },{ id: 'bot-login',role: 'bot-login',type: 'long-running' }] }] }));
    await sequence(f)('@codex apakah saat ini projek bot check kita jalan?');
    expect(classify).not.toHaveBeenCalled(); expect(f.service.submit).toHaveBeenCalledExactlyOnceWith('123','status','bot-check','api',50,1001);
  });
  it('routes a plain status question directly without asking either model',async () => {
    const classify = vi.fn(); const f = fixture({ classify });
    await sequence(f)('apakah projek bot check sedang berjalan?');
    expect(classify).not.toHaveBeenCalled(); expect(f.service.submit).toHaveBeenCalledExactlyOnceWith('123','status','bot-check','api',50,1001);
  });
  it('selects API source for an API investigation rather than defaulting to PHP',async () => {
    const f = fixture(); await sequence(f)('@codex periksa kode API, kenapa sering timeout?');
    expect(f.service.submit).toHaveBeenCalledWith('123','analyze','bot-check','api',50,1001,'periksa kode API, kenapa sering timeout?');
  });
  it('clears pending clarification when the owner uses a direct command',async () => {
    const classify = vi.fn<IntentProvider['classify']>(async () => ({ intent: { decision: 'clarify',action: null,target: null } }));
    const f = fixture({ classify }); const send = sequence(f);
    await send('nyalakan'); await send('/scripts bot-check/api'); await send('project API');
    expect(classify.mock.calls[1]?.[1]).not.toHaveProperty('clarification');
    expect(f.service.submit).toHaveBeenCalledTimes(1); expect(f.service.submit).toHaveBeenCalledWith('123','status','bot-check','api',50,1002);
  });
  it('does not resume a pending mutation after a negative clarification answer',async () => {
    const classify = vi.fn<IntentProvider['classify']>().mockResolvedValueOnce({ intent: { decision: 'clarify',action: null,target: null } }).mockResolvedValueOnce({ intent: { decision: 'action',action: 'start',target: 'project' } });
    const f = fixture({ classify }); const send = sequence(f);
    await send('nyalakan'); await send('jangan jalankan API'); expect(f.service.submit).not.toHaveBeenCalled();
    expect(f.calls.some(call => String(call.payload.text).includes('Tidak ada tindakan'))).toBe(true);
  });
  it('uses a newly published script and alias without recreating the bot',async () => {
    const classify = vi.fn<IntentProvider['classify']>(async () => ({ intent: { decision: 'clarify',action: null,target: null } }));
    const f = fixture({ classify }); const send = sequence(f); await send('/scripts');
    f.service.store.scripts.mockImplementation(async () => ({ configRevision: 'b'.repeat(64),projects: [{ id: 'bot-check',name: 'Bot',analysisEnabled: true,scripts: [
      { id: 'api',role: 'api',type: 'long-running' },{ id: 'bot-login',role: 'bot-login',type: 'long-running' },
      { id: 'check-service',role: 'worker',type: 'long-running',name: 'Check service',aliases: ['cek premium'] },
    ] }] }));
    await send('jalankan cek premium');
    expect(f.service.submit).toHaveBeenCalledWith('123','start','bot-check','check-service',50,1002,undefined);
    expect(classify).toHaveBeenLastCalledWith('jalankan cek premium',expect.objectContaining({ scripts: expect.arrayContaining([expect.objectContaining({ id: 'check-service',aliases: ['cek premium'] })]) }));
  });
});
