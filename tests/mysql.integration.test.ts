import {MiniLogins} from '../apps/controller/src/mini-login.js';
import {MySqlAuthGroupStore,type AuthGroup} from '../apps/controller/src/codex-auth-groups.js';
import {transferKeys} from '../apps/agent/src/codex-auth-transfer.js';
import {WorkspaceService} from '../apps/controller/src/workspace-service.js';
import { MySqlMiniStore } from '../apps/controller/src/mini-store.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config as loadEnv } from 'dotenv';
import { createDatabase, migrateDatabase, verifyDatabase } from '../apps/controller/src/database.js';
import { MySqlLoopStore } from '../apps/controller/src/loop-store.js';
import { MySqlTaskStore } from '../apps/controller/src/task-store.js';
import { validApproval,registryChangeSchema, type TaskPayload } from '../packages/protocol/src/index.js';

// Explicit opt-in: operates on isolated test Agent IDs inside the configured
// development DB. It never runs a worker or calls Telegram.
describe.skipIf(process.env.RUN_MYSQL_TESTS !== '1')('actual MySQL persistence', () => {
  const agentId = 'test-' + randomUUID();
  const actor = '123456789';
  const groupIds:string[]=[];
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
      await pool.execute('DELETE FROM raa_mini_deletions WHERE agent_id=?',[agentId]);
      for(const id of groupIds)await pool.execute('DELETE FROM raa_codex_auth_groups WHERE id=?',[id]);
      await pool.execute('DELETE p FROM raa_mini_packets p JOIN raa_mini_sessions s ON s.id=p.session_id WHERE s.agent_id=?',[agentId]);
      await pool.execute('DELETE c FROM raa_mini_commands c JOIN raa_mini_sessions s ON s.id=c.session_id WHERE s.agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_mini_sessions WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE e FROM raa_task_events e JOIN raa_tasks t ON t.id=e.task_id WHERE t.agent_id=?',[agentId]);
      await pool.execute('DELETE a FROM raa_approvals a JOIN raa_tasks t ON t.id=a.task_id WHERE t.agent_id=?',[agentId]);
      await pool.execute('DELETE a FROM raa_audit_logs a JOIN raa_tasks t ON t.id=a.task_id WHERE t.agent_id=?',[agentId]);
      await pool.execute('DELETE a FROM raa_audit_logs a JOIN raa_codex_auth_operations o ON o.id=a.codex_auth_operation_id WHERE o.agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_ai_usage WHERE voice_message_id IN (SELECT id FROM raa_voice_messages WHERE agent_id=?)',[agentId]);
      await pool.execute('DELETE FROM raa_voice_messages WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_codex_auth_operations WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_codex_auth_state WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_dialogue_messages WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_dialogue_state WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE s FROM raa_agent_steps s JOIN raa_agent_runs r ON r.id=s.run_id WHERE r.agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_agent_runs WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_tasks WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_registry_changes WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_scripts WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_projects WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_workspace_receipts WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_workspace_operations WHERE agent_id=?',[agentId]);
      await pool.execute('DELETE FROM raa_agents WHERE id=?',[agentId]);
    } finally { await pool.end(); }
  });
  it('recovers an owner-scoped notification request receipt after Controller store replacement',async()=>{
    const key='notification:'+actor+':'+randomUUID();const task=await store.create(actor,agentId,payload,key);
    const replacement=new MySqlTaskStore(pool);
    expect((await replacement.requestTask(actor,key))?.id).toBe(task.id);
    expect(await replacement.requestTask('999',key)).toBeUndefined();
    expect(await replacement.requestTask(actor,'notification:'+actor+':'+randomUUID())).toBeUndefined();
    await pool.execute("UPDATE raa_tasks SET status='completed' WHERE id=? AND agent_id=?",[task.id,agentId]);
  });
  it('persists async workspace receipts, prevents duplicate dispatch and reads results after Controller replacement',async()=>{
    const sent:any[]=[],service=new WorkspaceService(actor,()=>true,(_id,event)=>{sent.push(event);return true;},pool),id=randomUUID(),reviewId=randomUUID();
    await service.begin(agentId,{action:'project.apply',reviewId},id);await expect.poll(()=>sent.length).toBe(1);
    await service.progress(agentId,id,'cloning');await service.result(agentId,{id,ok:true,code:'OK',data:{projectId:'receipt-test',path:'/private/test',codeReady:true,runtimeReady:false}});
    await expect.poll(async()=> (await service.operation(id))?.status).toBe('completed');
    const replacement=new WorkspaceService(actor,()=>true,()=>{throw new Error('must not dispatch');},pool);
    expect(await replacement.operation(id)).toMatchObject({agentId,status:'completed',result:{data:{projectId:'receipt-test'}}});
    expect((await replacement.begin(agentId,{action:'project.apply',reviewId},id)).status).toBe('completed');
    expect(await new WorkspaceService('999',()=>true,()=>false,pool).operation(id)).toBeUndefined();service.close();replacement.close();
  });
  it('retains private Mini App renewal sessions across Controller replacement and revokes logout',async()=>{
    const owner=String(Date.now()).slice(-12),logins=new MiniLogins(owner,pool),token=await logins.issue();
    try{const replacement=new MiniLogins(owner,pool);expect(await replacement.valid(token)).toBe(true);expect(await new MiniLogins('other-owner',pool).valid(token)).toBe(false);
      const[rows]=await pool.execute('SELECT token_hash FROM raa_mini_logins WHERE actor_id=?',[owner]);expect(JSON.stringify(rows)).not.toContain(token);await replacement.revoke(token);expect(await logins.valid(token)).toBe(false);
    }finally{await pool.execute('DELETE FROM raa_mini_logins WHERE actor_id=?',[owner]);}
  });
  it('transactionally deletes only confirmed session data, retains cleanup receipts across restart and refuses UUID reuse',async()=>{
    const mini=new MySqlMiniStore(pool,actor,agentId,'ab'.repeat(32)),id=randomUUID(),kept=randomUUID(),artifact=randomUUID();await mini.create(id,'poc');await mini.create(kept,'poc');
    const command={id:randomUUID(),sessionId:id,projectId:'poc',actorId:actor,expiresAt:Date.now()+60000,action:'delete' as const,confirmed:true as const};await mini.command(command);await mini.beginDeletion((await mini.session(id))!,command.id);
    await mini.packet({sessionId:id,sequence:1,eventId:randomUUID(),part:0,parts:1,body:Buffer.from('private-history').toString('base64')});await pool.execute('INSERT INTO raa_mini_artifacts VALUES(?,?,?,?,?,?,?)',[artifact,id,'a'.repeat(64),'preview.png','image/png',10,Date.now()+100000]);
    await expect(new MySqlMiniStore(pool,'999',agentId,'ab'.repeat(32)).completeDeletion(command.id,5)).rejects.toThrow('DELETE_RECEIPT_MISMATCH');expect(await mini.session(id)).toBeDefined();
    expect(await mini.completeDeletion(command.id,5)).toEqual([artifact]);expect(await mini.session(id)).toBeUndefined();expect(await mini.session(kept)).toBeDefined();
    const restarted=new MySqlMiniStore(pool,actor,agentId,'ab'.repeat(32));expect((await restarted.deletion(command.id))?.status).toBe('cleaning');expect(await restarted.completeDeletion(command.id,5)).toEqual([artifact]);await restarted.finishDeletion(command.id);
    expect((await restarted.deletion(command.id))?.status).toBe('succeeded');expect(await restarted.completeDeletion(command.id,5)).toEqual([]);await expect(restarted.completeDeletion(command.id,6)).rejects.toThrow('DELETE_RECEIPT_MISMATCH');await expect(restarted.create(id,'poc')).rejects.toThrow('SESSION_DELETED');
    for(const table of ['raa_mini_packets','raa_mini_commands','raa_mini_artifacts']){const[rows]=await pool.execute(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id=?`,[id]);expect(Number((rows as any)[0].n)).toBe(0);}
    const failed={...command,id:randomUUID(),sessionId:kept};await restarted.command(failed);await restarted.beginDeletion((await restarted.session(kept))!,failed.id);await restarted.failDeletion(failed.id);expect(await restarted.session(kept)).toBeDefined();expect(await restarted.deleting(kept)).toBeUndefined();
  });
  it('keeps sessions with identical project IDs bound to their own Agent',async()=>{
    const mini=new MySqlMiniStore(pool,actor,agentId,'ab'.repeat(32)),first=randomUUID(),second=randomUUID(),other=agentId+'-other';
    try{await mini.create(first,'same',agentId);await mini.create(second,'same',other);const restarted=new MySqlMiniStore(pool,actor,agentId,'ab'.repeat(32));expect((await restarted.session(first))?.agentId).toBe(agentId);expect((await restarted.session(second))?.agentId).toBe(other);expect((await restarted.sessions()).filter(s=>s.id===first||s.id===second)).toHaveLength(2);expect(await new MySqlMiniStore(pool,'999',agentId,'ab'.repeat(32)).session(second)).toBeUndefined();}
    finally{await pool.execute('DELETE FROM raa_mini_sessions WHERE id IN (?,?)',[first,second]);}
  });
  it('renames and archives Mini App sessions only on a scoped receipt, and preserves restore across duplicate receipts',async()=>{
    const mini=new MySqlMiniStore(pool,actor,agentId,'ab'.repeat(32)),id=randomUUID();await mini.create(id,'poc');await mini.metadata(id,{title:'Investigasi Windows'});
    expect((await new MySqlMiniStore(pool,actor,agentId,'ab'.repeat(32)).session(id))?.title).toBe('Investigasi Windows');
    const command={id:randomUUID(),sessionId:id,projectId:'poc',actorId:actor,expiresAt:Date.now()+60000,action:'archive' as const};await mini.command(command);expect((await mini.session(id))?.archived).toBe(false);
    await new MySqlMiniStore(pool,'999',agentId,'ab'.repeat(32)).archiveReceipt(id,command.id);expect((await mini.session(id))?.archived).toBe(false);
    await mini.archiveReceipt(id,randomUUID());expect((await mini.session(id))?.archived).toBe(false);
    await mini.archiveReceipt(id,command.id);expect((await mini.session(id))?.archived).toBe(true);
    await mini.metadata(id,{archived:false});await mini.archiveReceipt(id,command.id);expect((await mini.session(id))?.archived).toBe(false);expect((await mini.session(id))?.title).toBe('Investigasi Windows');
    const unrelated={...command,id:randomUUID(),action:'open' as const};await mini.command(unrelated);await mini.archiveReceipt(id,unrelated.id);expect((await mini.session(id))?.archived).toBe(false);
  });
  it('persists encrypted Mini App packets with contiguous acks and command deduplication',async()=>{
    const mini=new MySqlMiniStore(pool,actor,agentId,'ab'.repeat(32)),id=randomUUID();await mini.create(id,'poc');
    const command={id:randomUUID(),sessionId:id,projectId:'poc',actorId:actor,expiresAt:Date.now()+60000,action:'open' as const};
    expect((await mini.command(command)).fresh).toBe(true);expect((await mini.command(command)).fresh).toBe(false);
    await expect(mini.command({...command,action:'interrupt'})).rejects.toThrow('COMMAND_ID_CONFLICT');
    const eventId=randomUUID(),packet={sessionId:id,sequence:2,eventId,part:1,parts:2,body:Buffer.from('private second').toString('base64')};
    expect(await mini.packet(packet)).toBe(0);expect(await mini.packets(id,0)).toHaveLength(0);
    expect(await mini.packet({...packet,sequence:1,part:0,body:Buffer.from('private first').toString('base64')})).toBe(2);
    expect(await mini.packet(packet)).toBe(2);expect(await mini.packets(id,0)).toHaveLength(2);
    expect(await new MySqlMiniStore(pool,'999',agentId,'ab'.repeat(32)).session(id)).toBeUndefined();
    const [rows]=await pool.query<any[]>('SELECT encrypted_body FROM raa_mini_packets WHERE session_id=?',[id]);
    expect(JSON.stringify(rows)).not.toContain('private');
    expect((await new MySqlMiniStore(pool,actor,agentId,'ab'.repeat(32)).session(id))?.cursor).toBe(2);
  });
  it('journals loop steps durably, deduplicates delivery, scopes details and interrupts without replay',async()=>{
    const journal=new MySqlLoopStore(pool);const key='loop-test:'+randomUUID();
    const first=await journal.begin(actor,agentId,'poc',key);expect(first.fresh).toBe(true);
    await journal.step(first.run.id,1,'files',{query:'semrush'});
    expect((await new MySqlLoopStore(pool).begin(actor,agentId,'poc',key)).fresh).toBe(false);
    expect(await journal.detail(first.run.id,'999',agentId)).toBeUndefined();
    await journal.recover(agentId,actor);
    expect((await journal.begin(actor,agentId,'poc',key)).run.status).toBe('interrupted');
    expect(await journal.detail(first.run.id,actor,agentId)).toContain('started');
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
  it('queues stop/restart without approvals and retains owner scope', async () => {
    for (const action of ['stop','restart'] as const) {
      const request = await store.create(actor,agentId,{ ...payload,action },'test:' + randomUUID());
      expect(request.status).toBe('queued');expect(request.approvalId).toBeUndefined();
      expect(await store.get(request.id,'999')).toBeUndefined();
      const dispatch=await store.claim(agentId,'test-secret');expect(dispatch?.id).toBe(request.id);expect(dispatch?.approval).toBeUndefined();
      expect(validApproval(dispatch!,'test-secret')).toBe(true);
      await store.event(agentId,{taskId:request.id,eventId:randomUUID(),sequence:1,status:'completed',result:{code:action==='stop'?'STOPPED':'STARTED'}});
    }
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
  it('deduplicates voice input across stores and links the direct task transactionally',async()=>{
    const voice=store.voice;const updateId=Number.parseInt(randomUUID().replaceAll('-','').slice(0,12),16);
    const input={updateId,actorId:actor,agentId,chatId:actor,messageId:77,duration:1};
    const id=await voice.receive(input);expect(id).toBeDefined();expect(await new MySqlTaskStore(pool).voice.receive(input)).toBeUndefined();
    await voice.transcribed(id!,'Jalankan dummy','openai/whisper-large-v3-turbo',640,1,.00001);
    const request=await store.create(actor,agentId,{...payload,inputSource:'voice',voiceMessageId:id!},'voice:'+id);
    expect(request.status).toBe('queued');expect((await store.create(actor,agentId,{...payload,inputSource:'voice',voiceMessageId:id!},'voice:'+id)).id).toBe(request.id);
    const [rows]=await pool.query('SELECT task_id,status FROM raa_voice_messages WHERE id=?',[id]);expect(JSON.stringify(rows)).toContain(request.id);expect(JSON.stringify(rows)).toContain('routed');
    await voice.recover(agentId);const [after]=await pool.query('SELECT status FROM raa_voice_messages WHERE id=?',[id]);expect(JSON.stringify(after)).toContain('routed');
    await pool.execute('UPDATE raa_tasks SET expires_at=? WHERE id=?',[Date.now()-1,request.id]);await store.recover(agentId);
  });
  it('persists coding consent context across store instances and invalidates old approvals on read-only hold',async()=>{
    const plan=await store.create(actor,agentId,{...payload,action:'plan',prompt:'Investigasi saja'},'plan:'+randomUUID());
    const proposal={id:randomUUID(),hash:'b'.repeat(64),baseCommit:'c'.repeat(40),expiresAt:new Date(Date.now()+1800000).toISOString(),summary:'Perbaiki sum setelah approval',files:['sum.cjs']};
    await pool.execute("UPDATE raa_tasks SET status='dispatched' WHERE id=?",[plan.id]);
    await store.event(agentId,{taskId:plan.id,eventId:randomUUID(),sequence:1,status:'completed',result:{code:'PLAN_READY',proposal}});
    expect((await new MySqlTaskStore(pool).codingPlans(actor,agentId,'poc')).map(task=>task.id)).toContain(plan.id);
    const codePayload:TaskPayload={...payload,action:'code',proposalId:proposal.id,proposalHash:proposal.hash,approvedPlan:proposal};
    const code=await store.create(actor,agentId,codePayload,'coding:'+randomUUID());
    expect((await new MySqlTaskStore(pool).codingPlans(actor,agentId,'poc')).map(task=>task.id)).toContain(code.id);
    expect(await store.holdCoding(actor,agentId)).toBeGreaterThanOrEqual(2);
    expect((await store.get(plan.id,actor))?.cancelRequested).toBe(true);expect((await store.get(code.id,actor))?.status).toBe('cancelled');
    expect(await new MySqlTaskStore(pool).approve(code.approvalId!,actor,true)).toBeUndefined();
    await expect(store.create(actor,agentId,codePayload,'blocked:'+randomUUID())).rejects.toThrow('PLAN_UNAVAILABLE');
    expect(await new MySqlTaskStore(pool).codingPlans(actor,agentId,'poc')).toEqual([]);
  });
  it('persists script discussion and requires single-use approval before native execution dispatch',async()=>{
    const plan=await store.create(actor,agentId,{...payload,action:'script-plan',prompt:'Inspect fixture',scriptRequest:{entrypoint:'fixture.cjs',ids:['1915'],prepare:true}},'script-plan:'+randomUUID());
    const scriptProposal={id:randomUUID(),hash:'d'.repeat(64),entrypoint:'fixture.cjs',runtime:'node' as const,executable:'C:/node.exe',mode:'single-id' as const,ids:['1915'],summary:'Fixture; prints ID only',sourceHash:'e'.repeat(64),expiresAt:new Date(Date.now()+1800000).toISOString(),ready:true};
    await pool.execute("UPDATE raa_tasks SET status='dispatched' WHERE id=?",[plan.id]);await store.event(agentId,{taskId:plan.id,eventId:randomUUID(),sequence:1,status:'completed',result:{code:'SCRIPT_PLAN_READY',scriptProposal}});
    expect((await new MySqlTaskStore(pool).scriptGuides(actor,agentId,'poc')).map(task=>task.id)).toContain(plan.id);
    const key='script-run:'+plan.id;const request=await store.create(actor,agentId,{...payload,action:'script-run',scriptProposal},key);expect(request.status).toBe('awaiting_approval');expect((await store.create(actor,agentId,{...payload,action:'script-run',scriptProposal},key)).id).toBe(request.id);
    expect(await store.approve(request.approvalId!,'wrong-owner',true)).toBeUndefined();expect((await store.approve(request.approvalId!,actor,true))?.status).toBe('queued');expect(await store.approve(request.approvalId!,actor,true)).toBeUndefined();
    await pool.execute("UPDATE raa_tasks SET status='dispatched' WHERE id=?",[request.id]);await store.event(agentId,{taskId:request.id,eventId:randomUUID(),sequence:1,status:'completed',result:{code:'SCRIPT_RUN_COMPLETED',scriptRuns:[{args:['1915'],status:'completed',exitCode:0,output:'fixture'}]}});
  });
  it('retains topic parameters across store restart and invalidates old pending approval on correction',async()=>{
    await store.memory!.append(actor,agentId,'poc','memory-first','user','service pngtree ID 1942 browser test-browser','dummy');
    await store.memory!.append(actor,agentId,'poc','memory-interject','user','status api','api');
    const pending=await store.create(actor,agentId,{...payload,action:'service-test',testId:'fixture'},'context-approval:'+randomUUID());
    await new MySqlTaskStore(pool).memory!.append(actor,agentId,'poc','memory-correct','user','ganti ID jadi 1943','dummy');
    const view=await new MySqlTaskStore(pool).memory!.read(actor,agentId,'poc');expect(view.state.active).toBe('pngtree');expect(view.state.topics[0]?.ids).toEqual(['1943']);expect(view.state.topics[0]?.browser).toBe('test-browser');expect((await store.get(pending.id,actor))?.status).toBe('cancelled');
    expect((await store.memory!.read(actor,agentId,'other')).recent).toEqual([]);
    await store.memory!.append(actor,agentId,'poc','memory-correct','user','ganti ID jadi 999','dummy');expect((await store.memory!.read(actor,agentId,'poc')).state.topics[0]?.ids).toEqual(['1943']);
  });
  it('persists group metadata and transfer context through MySQL JSON normalization and restart',async()=>{
    const groupStore=new MySqlAuthGroupStore(pool),group:AuthGroup={id:randomUUID(),actorId:actor,sourceAgentId:agentId,mode:'switch',expiresAt:new Date(Date.now()+600000).toISOString(),createdAt:Date.now(),status:'preparing',sourceOperationId:randomUUID(),sourceStarted:false,cancelRequested:false,targets:[{agentId:'fixture-recipient',operationId:randomUUID(),status:'pending'}]};groupIds.push(group.id);
    expect(await groupStore.create(group)).toEqual(group);expect(await groupStore.create({...group,sourceOperationId:randomUUID()})).toEqual(group);
    await expect(groupStore.create({...group,id:randomUUID()})).rejects.toThrow('CODEX_BUSY');
    await expect(groupStore.create({...group,sourceAgentId:'different'})).rejects.toThrow('REQUEST_CONFLICT');
    group.cancelRequested=true;group.status='cancelled';await groupStore.save(group);expect((await new MySqlAuthGroupStore(pool).list(actor)).find(g=>g.id===group.id)).toEqual(group);expect(await groupStore.list('other')).toEqual([]);
    const command={id:randomUUID(),actorId:actor,action:'receive' as const,expiresAt:group.expiresAt,transfer:{groupId:group.id,sourceAgentId:agentId}};
    await store.auth.create(agentId,command);expect((await new MySqlTaskStore(pool).auth.get(agentId,actor,command.id))?.command).toEqual(command);expect((await store.auth.create(agentId,command)).command).toEqual(command);
    const state={generation:randomUUID(),status:'signed_out' as const,readiness:'unchecked' as const,checkedAt:new Date().toISOString()};
    expect(await store.auth.progress(agentId,{command:{...command,transfer:{...command.transfer,sourceAgentId:'wrong'}},status:'succeeded',code:'OK',sequence:1,state,observedAt:new Date().toISOString()})).toBe(false);
    expect(await store.auth.progress(agentId,{command,status:'cancelled',code:'CANCELLED',sequence:2,state,observedAt:new Date().toISOString()})).toBe(true);
    const source={...command,id:randomUUID(),action:'switch' as const,transfer:{...command.transfer,targets:[{agentId:'fixture-recipient',operationId:group.targets[0]!.operationId,publicKey:transferKeys().publicKey}]}};
    await store.auth.create(agentId,source);expect(await store.auth.claim(agentId,actor)).toEqual(source);expect(await store.auth.progress(agentId,{command:source,status:'cancelled',code:'CANCELLED',sequence:2,state,observedAt:new Date().toISOString()})).toBe(true);
  });
  it('reserves account operations, persists ordered results, and never replays a dispatched login',async()=>{
    const auth=store.auth;const command={id:randomUUID(),actorId:actor,action:'connect' as const,expiresAt:new Date(Date.now()+600000).toISOString()};
    const first=await auth.create(agentId,command);expect(first.status).toBe('pending');
    expect((await auth.create(agentId,command)).command).toEqual(command);
    await expect(auth.create(agentId,{...command,id:randomUUID()})).rejects.toThrow('CODEX_BUSY');
    await expect(store.create(actor,agentId,{...payload,action:'analyze',prompt:'Inspect logs'},'auth-blocked:'+randomUUID())).rejects.toThrow('CODEX_BUSY');
    expect(await auth.claim(agentId,actor)).toEqual(command);expect(await auth.claim(agentId,actor)).toBeUndefined();
    const state={generation:randomUUID(),status:'signed_in' as const,readiness:'unchecked' as const,checkedAt:new Date().toISOString(),accountMasked:'a***@e***.test',fingerprint:'f'.repeat(64),plan:'plus' as const};
    const event={command,status:'succeeded' as const,code:'OK' as const,sequence:2,state,observedAt:new Date().toISOString()};
    expect(await auth.progress(agentId,event)).toBe(true);expect(await auth.progress(agentId,event)).toBe(true);
    expect((await auth.state(agentId)).activeOperationId).toBeUndefined();expect(await auth.operations(agentId,'wrong-owner')).toEqual([]);
    const newer={...state,generation:randomUUID(),status:'signed_out' as const};await auth.snapshot(agentId,newer,[],Date.now()+1000);
    await auth.progress(agentId,{...event,sequence:1});expect((await auth.state(agentId)).state?.generation).toBe(newer.generation);
    const [audit]=await pool.query('SELECT outcome FROM raa_audit_logs WHERE codex_auth_operation_id=?',[command.id]);expect(JSON.stringify(audit)).toContain('succeeded');
    const lost={...command,id:randomUUID()};await auth.create(agentId,lost);await auth.claim(agentId,actor);await auth.deliveryUnknown(agentId,lost.id);
    await auth.snapshot(agentId,newer,[lost.id],Date.now()+2000);expect((await auth.get(agentId,actor,lost.id))?.code).toBe('LEDGER_LOST');expect((await auth.state(agentId)).activeOperationId).toBe(lost.id);expect(await auth.claim(agentId,actor)).toBeUndefined();
  });
});
