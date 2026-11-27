import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config as loadEnv } from 'dotenv';
import { createDatabase, migrateDatabase, verifyDatabase } from '../apps/controller/src/database.js';
import { MySqlTaskStore } from '../apps/controller/src/task-store.js';
import { validApproval,registryChangeSchema, type TaskPayload } from '../packages/protocol/src/index.js';

// Explicit opt-in: operates on isolated test Agent IDs inside the configured
// development DB. It never runs a worker or calls Telegram.
describe.skipIf(process.env.RUN_MYSQL_TESTS !== '1')('actual MySQL persistence', () => {
  const agentId = 'test-' + randomUUID();
  const actor = '123456789';
  let pool: ReturnType<typeof createDatabase>;
  let store: MySqlTaskStore;
  const payload: TaskPayload = { action: 'start',projectId: 'poc',scriptId: 'dummy',configRevision: 'a'.repeat(64),lines: 50 };
  beforeAll(async () => {
    loadEnv({ path: process.env.ENV_FILE ?? '.env' });
    pool = createDatabase();
    await migrateDatabase(pool); await migrateDatabase(pool); await verifyDatabase(pool);
    store = new MySqlTaskStore(pool);
    await store.registry(agentId,{ configRevision: payload.configRevision,projects: [{ id: 'poc',name: 'Integration test',scripts: [{ id: 'dummy',type: 'long-running' }] }] });
  });
  afterAll(async () => {
    if (!pool) return;
    try {
      await pool.execute('DELETE e FROM raa_task_events e JOIN raa_tasks t ON t.id=e.task_id WHERE t.agent_id=?',[agentId]);
      await pool.execute('DELETE a FROM raa_approvals a JOIN raa_tasks t ON t.id=a.task_id WHERE t.agent_id=?',[agentId]);
      await pool.execute('DELETE a FROM raa_audit_logs a JOIN raa_tasks t ON t.id=a.task_id WHERE t.agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_tasks WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_registry_changes WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_scripts WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_projects WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_agents WHERE id=?',[agentId]);
    } finally { await pool.end(); }
  });
  it('deduplicates concurrent submissions, serializes mutations, and recovers without blind replay', async () => {
    const key = 'test:' + randomUUID();
    const [a,b] = await Promise.all([store.create(actor,agentId,payload,key),store.create(actor,agentId,payload,key)]);
    expect(a.id).toBe(b.id);
    const first = await store.claim(agentId,'test-secret');
    expect(first?.id).toBe(a.id);
    await store.recover(agentId,true);
    await store.create(actor,agentId,payload,'test:' + randomUUID());
    expect(await store.claim(agentId,'test-secret')).toBeUndefined();
    expect(await store.uncertain(agentId)).toContain(a.id);
    const event = { taskId: a.id,eventId: randomUUID(),sequence: 1,status: 'completed' as const,result: { code: 'STARTED' as const,pid: 123 } };
    expect(await store.event(agentId,event)).toBe(true);
    expect(await store.event(agentId,event)).toBe(true);
    expect((await new MySqlTaskStore(pool).get(a.id,actor))?.status).toBe('completed');
    const next = await store.claim(agentId,'test-secret');
    expect(next).toBeDefined();
    await store.event(agentId,{ taskId: next!.id,eventId: randomUUID(),sequence: 1,status: 'completed',result: { code: 'ALREADY_RUNNING' } });
  });
  it('consumes approval once, signs exactly that payload, and rejects actor mismatch/replay', async () => {
    const request = await store.create(actor,agentId,{ ...payload,action: 'stop' },'test:' + randomUUID());
    expect(request.status).toBe('awaiting_approval');
    expect((await store.list(actor)).find(task => task.id === request.id)?.approvalId).toBe(request.approvalId);
    expect(await store.approve(request.approvalId!,'999',true)).toBeUndefined();
    const results = await Promise.all([store.approve(request.approvalId!,actor,true),store.approve(request.approvalId!,actor,true)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const dispatch = await store.claim(agentId,'test-secret');
    expect(dispatch?.id).toBe(request.id);
    expect(validApproval(dispatch!,'test-secret')).toBe(true);
    expect(await store.approve(request.approvalId!,actor,true)).toBeUndefined();
    await store.event(agentId,{ taskId: request.id,eventId: randomUUID(),sequence: 1,status: 'completed',result: { code: 'STOPPED' } });
  });
  it('expires queued work instead of dispatching it later', async () => {
    const request = await store.create(actor,agentId,payload,'test:' + randomUUID());
    await pool.execute('UPDATE raa_tasks SET expires_at=? WHERE id=?',[Date.now()-1000,request.id]);
    await store.recover(agentId);
    expect((await store.get(request.id,actor))?.status).toBe('expired');
    expect(await store.claim(agentId,'test-secret')).toBeUndefined();
  });
  it('persists an idempotent registry request, reserves configuration changes, and releases it on a durable result',async () => {
    const request = registryChangeSchema.parse({ id: randomUUID(),actorId: actor,projectId: 'poc',baseRevision: payload.configRevision,
      definition: { id: 'new-script',name: 'New script',runtime: 'node',entrypoint: 'new-script.mjs' } });
    const first = await store.createRegistryChange(agentId,request);
    expect(first.status).toBe('pending');
    expect((await new MySqlTaskStore(pool).createRegistryChange(agentId,request)).request).toEqual(request);
    await expect(store.create(actor,agentId,payload,'registry-blocked:'+randomUUID())).rejects.toThrow('REGISTRY_UPDATING');
    expect(await store.registryChanges(agentId,'999')).toEqual([]);
    await store.registryResult(agentId,{ id: request.id,status: 'rejected',code: 'INVALID_SCRIPT',configRevision: payload.configRevision });
    expect((await store.registryChanges(agentId,actor))[0]?.result?.code).toBe('INVALID_SCRIPT');
    const next = await store.create(actor,agentId,payload,'registry-released:'+randomUUID());expect(next.status).toBe('queued');
    await pool.execute('UPDATE raa_tasks SET expires_at=? WHERE id=?',[Date.now()-1,next.id]);await store.recover(agentId);
  });
});
