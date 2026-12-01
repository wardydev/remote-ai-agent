import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';
import { AgentRegistry } from '../apps/controller/src/agents.js';
import { TaskService } from '../apps/controller/src/tasks.js';
import { MySqlTaskStore, type TaskRecord, type TaskStore } from '../apps/controller/src/task-store.js';
import { payloadHash, type ScriptTask, type TaskPayload } from '../packages/protocol/src/index.js';

const payload: TaskPayload = { action: 'start',projectId: 'poc',scriptId: 'dummy',configRevision: 'a'.repeat(64),lines: 50 };
const metrics = { hostname: 'test',platform: 'win32',release: 'test',uptimeSeconds: 1,totalMemoryBytes: 1,freeMemoryBytes: 1 };
const example: TaskRecord = { id: randomUUID(),actorId: '123',agentId: 'rdp-01',payload,status: 'queued',sequence: 0,version: 1,expiresAt: Date.now()+120_000 };

describe('task orchestration safety', () => {
  function fixture() {
    const agents = new AgentRegistry(); agents.observe('rdp-01',metrics); agents.setCapabilities('rdp-01',['script.control']);
    const store = {
      heartbeat: vi.fn(async () => {}),
      scripts: vi.fn(async () => ({ configRevision: payload.configRevision,projects: [{ id: 'poc',name: 'PoC',scripts: [{ id: 'dummy',type: 'long-running' }] }] })),
      create: vi.fn(async () => example),approve: vi.fn(),registry: vi.fn(),event: vi.fn(async () => true),
      recover: vi.fn(async () => {}),uncertain: vi.fn(async () => [] as string[]),
      claim: vi.fn(async (): Promise<ScriptTask | undefined> => undefined),
      get: vi.fn(),list: vi.fn(),notifyTarget: vi.fn(),notifications: vi.fn(),notified: vi.fn(),
    };
    const send = vi.fn((_id: string,_message: object) => true);
    const service = new TaskService(store as TaskStore,agents,'rdp-01','secret',send,'123');
    return { service,store,agents,send };
  }
  it('persists an idempotency key scoped to owner and Telegram update', async () => {
    const f = fixture();
    await f.service.submit('123','start','poc','dummy',50,987);
    expect(f.store.create).toHaveBeenCalledWith('123','rdp-01',payload,'telegram:123:987');
  });
  it('does not queue new actions for offline agents or ambiguous/unregistered targets', async () => {
    const f = fixture();
    await expect(f.service.submit('123','start','poc','missing',50,1)).rejects.toThrow('UNKNOWN_SCRIPT');
    f.agents.disconnect('rdp-01');
    await expect(f.service.submit('123','start','poc','dummy',50,2)).rejects.toThrow('AGENT_OFFLINE');
    expect(f.store.create).not.toHaveBeenCalled();
  });
  it('fences submissions and queued claims to the currently configured owner', async () => {
    const f = fixture();
    await expect(f.service.submit('456','start','poc','dummy',50,1)).rejects.toThrow('UNAUTHORIZED');
    expect(await f.service.approve(randomUUID(),'456',true)).toBeUndefined();
    await f.service.tick();
    expect(f.store.claim).toHaveBeenCalledWith('rdp-01','secret','123');
    expect(f.store.create).not.toHaveBeenCalled();
  });
  it('only sends after durable claim and turns a lost send into uncertainty', async () => {
    const f = fixture(); const trace: string[] = [];
    f.store.claim.mockImplementation(async () => { trace.push('committed'); return { id: example.id,actorId: '123',expiresAt: new Date(example.expiresAt).toISOString(),payload }; });
    f.send.mockImplementation(() => { trace.push('send'); return false; });
    await f.service.tick();
    expect(trace).toEqual(['committed','send']);
    expect(f.store.recover).toHaveBeenCalledWith('rdp-01',true);
  });
  it('reconciles unknown tasks without replaying their executable payload', async () => {
    const f = fixture(); f.store.uncertain.mockResolvedValue([example.id]);
    await f.service.tick();
    expect(f.send).toHaveBeenCalledWith('rdp-01',expect.objectContaining({ type: 'task.reconcile',payload: { taskIds: [example.id] } }));
    expect(f.send.mock.calls.some(([,message]) => (message as { type?: string }).type === 'task.execute')).toBe(false);
  });
});

describe('MySQL transaction boundaries without a live server', () => {
  const dbRow = (status = 'dispatched') => ({ id: example.id,actor_id: '123',agent_id: 'rdp-01',payload_json: payload,status,
    expires_at: example.expiresAt,sequence: 0,notification_version: 1 });
  function fixture(answer: (sql: string,args?: unknown[]) => unknown[][]) {
    const execute = vi.fn(async (sql: string,args?: unknown[]) => answer(sql,args));
    const connection = { execute,beginTransaction: vi.fn(async () => {}),commit: vi.fn(async () => {}),rollback: vi.fn(async () => {}),release: vi.fn() };
    const pool = { getConnection: vi.fn(async () => connection) };
    return { store: new MySqlTaskStore(pool as unknown as Pool),connection,execute };
  }
  it('returns a persisted duplicate without creating another task or approval', async () => {
    const f = fixture(sql => sql.includes('idempotency_key=?') ? [[dbRow('queued')]] : [[]]);
    expect((await f.store.create('123','rdp-01',payload,'same-key')).id).toBe(example.id);
    expect(f.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false);
    expect(f.connection.commit).toHaveBeenCalledOnce();
  });
  it('rolls back a submission whose cached target revision changed', async () => {
    const f = fixture(sql => sql.includes('SELECT config_revision') ? [[{ config_revision: 'b'.repeat(64) }]] : [[]]);
    await expect(f.store.create('123','rdp-01',payload,'key')).rejects.toThrow('REGISTRY_CHANGED');
    expect(f.connection.rollback).toHaveBeenCalledOnce();
    expect(f.connection.commit).not.toHaveBeenCalled();
  });
  it('locks an approval and rejects the wrong actor or a replay before updating the task', async () => {
    const f = fixture(sql => sql.startsWith('SELECT t.agent_id')?[[{agent_id:'rdp-01'}]]: [[{ actor_id: '456',status: 'pending' }]]);
    expect(await f.store.approve(randomUUID(),'123',true)).toBeUndefined();
    expect(f.execute.mock.calls.find(([sql])=>sql.includes('FROM raa_approvals WHERE'))?.[0]).toContain('FOR UPDATE');
    expect(f.execute.mock.calls.findIndex(([sql])=>sql.includes('FROM raa_agents'))).toBeLessThan(f.execute.mock.calls.findIndex(([sql])=>sql.includes('FROM raa_approvals WHERE')));
    expect(f.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
    const consumed = fixture(sql=>sql.startsWith('SELECT t.agent_id')?[[{agent_id:'rdp-01'}]]:[[{ actor_id: '123',status: 'consumed' }]]);
    expect(await consumed.store.approve(randomUUID(),'123',true)).toBeUndefined();
  });
  it('holds plans and pending coding atomically while requesting cancellation of active coding',async()=>{
    const rows=[{...dbRow('completed'),id:'plan',action:'plan'},{...dbRow('awaiting_approval'),id:'pending',action:'code'},{...dbRow('queued'),id:'queued',action:'code'},{...dbRow('running'),id:'active',action:'code'}];
    const f=fixture(sql=>sql.includes("action IN ('plan','code')")?[rows]:[[]]);
    expect(await f.store.holdCoding('123','rdp-01')).toBe(4);
    const updates=f.execute.mock.calls.filter(([sql])=>sql.startsWith('UPDATE raa_tasks'));
    expect(updates.map(([,args])=>[args?.[0],args?.[2]])).toEqual([['completed','plan'],['cancelled','pending'],['cancelled','queued'],['running','active']]);
    expect(f.execute.mock.calls.some(([sql])=>/UPDATE raa_(?:scripts|agents|projects)/.test(sql))).toBe(false);expect(f.connection.commit).toHaveBeenCalledOnce();
  });
  it('cannot queue an old coding approval after its parent was held, even with an intact payload hash',async()=>{
    const proposal={id:randomUUID(),hash:'b'.repeat(64),baseCommit:'c'.repeat(40),expiresAt:new Date(Date.now()+1800000).toISOString(),files:['sum.cjs'],summary:'Repair sum'};
    const code:TaskPayload={...payload,action:'code',approvedPlan:proposal,proposalId:proposal.id,proposalHash:proposal.hash};
    const f=fixture(sql=>sql.startsWith('SELECT t.agent_id')?[[{agent_id:'rdp-01'}]]:sql.includes('FROM raa_approvals WHERE')?[[{id:'approval',task_id:example.id,actor_id:'123',status:'pending',payload_hash:payloadHash(code),expires_at:Date.now()+60000}]]:sql.includes('SELECT * FROM raa_tasks WHERE id=')?[[{...dbRow('awaiting_approval'),payload_json:code}]]:sql.includes('SELECT config_revision')?[[{config_revision:payload.configRevision}]]:sql.includes('SELECT cancel_requested,status')?[[{cancel_requested:1,status:'completed'}]]:[[]]);
    expect((await f.store.approve('approval','123',true))?.status).toBe('cancelled');
    expect(f.execute.mock.calls.find(([sql])=>sql.startsWith('UPDATE raa_tasks'))?.[1]?.[0]).toBe('cancelled');
  });
  it('persists late events without changing terminal task outcomes', async () => {
    const f = fixture(sql => sql.includes('SELECT * FROM raa_tasks') ? [[dbRow('completed')]] : [[]]);
    expect(await f.store.event('rdp-01',{ taskId: example.id,eventId: randomUUID(),sequence: 2,status: 'failed',result: { code: 'EXECUTION_FAILED' } })).toBe(true);
    expect(f.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO raa_task_events'))).toBe(true);
    expect(f.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE raa_tasks'))).toBe(false);
  });
  it('acknowledges persisted duplicate events without another write', async () => {
    const f = fixture(sql => sql.includes('SELECT * FROM raa_tasks') ? [[dbRow()]]
      : sql.includes('SELECT event_id') ? [[{ event_id: 'already-stored' }]] : [[]]);
    expect(await f.store.event('rdp-01',{ taskId: example.id,eventId: randomUUID(),sequence: 1,status: 'accepted' })).toBe(true);
    expect(f.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT') || sql.startsWith('UPDATE'))).toBe(false);
  });
  it('only allows explicit administrative correction of unknown outcomes and records an audit', async () => {
    const f = fixture(() => [[dbRow('unknown')]]);
    await f.store.resolveUnknown(example.id);
    expect(f.execute.mock.calls.some(([sql]) => sql.includes("status='failed'"))).toBe(true);
    expect(f.execute.mock.calls.some(([sql,args]) => sql.startsWith('INSERT INTO raa_audit_logs') && args?.includes('local-operator'))).toBe(true);
    const terminal = fixture(() => [[dbRow('completed')]]);
    await expect(terminal.store.resolveUnknown(example.id)).rejects.toThrow('not unknown');
    expect(terminal.connection.rollback).toHaveBeenCalledOnce();
  });
});

describe('voice execution contract and unknown diagnostics',()=>{
 it('preserves voice provenance in persistence but strips it from the claimed Agent payload',async()=>{
  const voiceId=randomUUID();const savedPayload={...payload,inputSource:'voice' as const,voiceMessageId:voiceId};
  const row={id:example.id,actor_id:'123',agent_id:'rdp-01',payload_json:savedPayload,status:'queued',expires_at:example.expiresAt,sequence:0,notification_version:1};
  const execute=vi.fn(async(sql:string)=>sql.includes('SELECT t.* FROM raa_tasks')?[[row]]:[[]]);
  const connection={execute,beginTransaction:vi.fn(async()=>{}),commit:vi.fn(async()=>{}),rollback:vi.fn(async()=>{}),release:vi.fn()};
  const store=new MySqlTaskStore({getConnection:async()=>connection} as unknown as Pool);
  const claimed=await store.claim('rdp-01','secret','123');expect(claimed?.payload).toEqual(payload);expect(savedPayload.voiceMessageId).toBe(voiceId);expect(savedPayload.inputSource).toBe('voice');
  expect(connection.commit).toHaveBeenCalledOnce();
 });
 it('sends a legacy-compatible task envelope even with a custom store returning voice metadata',async()=>{
  const agents=new AgentRegistry();agents.observe('rdp-01',metrics);agents.setCapabilities('rdp-01',['script.control']);
  const task:ScriptTask={id:example.id,actorId:'123',expiresAt:new Date(example.expiresAt).toISOString(),payload:{...payload,inputSource:'voice',voiceMessageId:randomUUID()}};
  const store={recover:vi.fn(async()=>{}),uncertain:vi.fn(async()=>[]),claim:vi.fn(async()=>task)};
  const send=vi.fn((_id:string,message:any)=>{
   if(message.type==='task.execute')expect(Object.keys(message.payload.payload).sort()).toEqual(['action','projectId','scriptId','configRevision','lines'].sort());return true;
  });
  const service=new TaskService(store as unknown as TaskStore,agents,'rdp-01','secret',send,'123');await service.tick();
  expect(send).toHaveBeenCalledWith('rdp-01',expect.objectContaining({type:'task.execute',payload:expect.objectContaining({id:task.id,payload})}));expect(task.payload.inputSource).toBe('voice');expect(store.recover).not.toHaveBeenCalledWith('rdp-01',true);
 });
});
