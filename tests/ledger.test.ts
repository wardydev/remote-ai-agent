import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExecutionLedger } from '../apps/agent/src/ledger.js';
import { approvalSignature, canTransition, payloadHash, scriptTaskSchema, validApproval, type ScriptTask } from '../packages/protocol/src/index.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); vi.restoreAllMocks(); });
export function task(action: ScriptTask['payload']['action'] = 'start'): ScriptTask {
  return { id: randomUUID(),actorId: '123',expiresAt: new Date(Date.now()+120_000).toISOString(),
    payload: { action,projectId: 'poc',scriptId: 'dummy',configRevision: 'a'.repeat(64),lines: 50 } };
}
describe('approval and task state safety', () => {
  it('binds approval to task, actor, expiry, target, action, and configuration', () => {
    const request = task('stop');
    const key = 'secret'.repeat(8);
    request.approval = { id: randomUUID(),expiresAt: request.expiresAt,signature: '0'.repeat(64) };
    request.approval.signature = approvalSignature(request,key);
    expect(validApproval(request,key)).toBe(true);
    expect(validApproval({ ...request,actorId: '456' },key)).toBe(false);
    expect(validApproval({ ...request,payload: { ...request.payload,configRevision: 'b'.repeat(64) } },key)).toBe(false);
    expect(validApproval(request,key,Date.parse(request.expiresAt))).toBe(false);
    expect(validApproval(task('stop'),key)).toBe(true);
    expect(validApproval(task('restart'),key)).toBe(true);
    expect(payloadHash(request.payload)).not.toBe(payloadHash({ ...request.payload,action: 'restart' }));
  });
  it('requires signed confirmation for an inferred process action and binds the flag',()=>{
    const request=task('stop');request.payload.confirmationRequired=true;
    expect(validApproval(request,'secret')).toBe(false);
    request.approval={id:randomUUID(),expiresAt:request.expiresAt,signature:'0'.repeat(64)};
    request.approval.signature=approvalSignature(request,'secret');expect(validApproval(request,'secret')).toBe(true);
    const changed=structuredClone(request);delete changed.payload.confirmationRequired;expect(payloadHash(changed.payload)).not.toBe(payloadHash(request.payload));expect(validApproval(changed,'secret')).toBe(false);
  });
  it('keeps terminal outcomes immutable and allows reconciliation from unknown', () => {
    expect(canTransition('unknown','completed')).toBe(true);
    expect(canTransition('unknown','queued')).toBe(false);
    expect(canTransition('completed','running')).toBe(false);
    expect(canTransition('dispatched','unknown')).toBe(true);
    expect(scriptTaskSchema.safeParse({ ...task(),payload: { ...task().payload,command: 'whoami' } }).success).toBe(false);
  });
});
describe('real SQLite execution ledger', () => {
  function fixture() {
    const dir = mkdtempSync(path.join(os.tmpdir(),'remote-ledger-'));
    cleanups.push(() => rmSync(dir,{ recursive: true,force: true }));
    const file = path.join(dir,'agent.sqlite');
    let ledger = new ExecutionLedger(file);
    cleanups.push(() => ledger.close());
    return { get ledger() { return ledger; }, reopen() { ledger.close(); ledger = new ExecutionLedger(file); }, file };
  }
  it('persists before execution, deduplicates, and only removes acknowledged outbox entries', () => {
    const f = fixture(); const request = task();
    expect(f.ledger.accept(request)).toBe('accepted');
    expect(f.ledger.get(request.id)?.status).toBe('accepted');
    expect(f.ledger.accept(request)).toBe('duplicate');
    f.ledger.emit(request.id,'running');
    f.ledger.emit(request.id,'completed',{ code: 'STARTED',pid: 100 });
    expect(f.ledger.outbox().map(event => event.sequence)).toEqual([1,2,3]);
    const id = f.ledger.outbox()[0]!.eventId;
    f.ledger.ack(id);
    f.reopen();
    expect(f.ledger.get(request.id)?.status).toBe('completed');
    expect(f.ledger.outbox()).toHaveLength(2);
    expect(f.ledger.outbox().some(event => event.eventId === id)).toBe(false);
  });
  it('recovers interrupted work as unknown and blocks another mutating task for that script', () => {
    const f = fixture(); const request = task();
    f.ledger.accept(request);
    f.ledger.emit(request.id,'running');
    f.reopen();
    expect(f.ledger.get(request.id)?.status).toBe('unknown');
    expect(f.ledger.accept(task())).toBe('busy');
    expect(f.ledger.accept(task('logs'))).toBe('accepted');
  });
  it('prevents approval replay even after its task completes and rolls back partial acceptance', () => {
    const f = fixture(); const request = task('stop');
    request.approval = { id: randomUUID(),expiresAt: request.expiresAt,signature: 'a'.repeat(64) };
    f.ledger.accept(request); f.ledger.emit(request.id,'completed',{ code: 'STOPPED' });
    const replay = { ...request,id: randomUUID() };
    expect(() => f.ledger.accept(replay)).toThrow();
    expect(f.ledger.get(replay.id)).toBeUndefined();
  });
  it('fences two runtimes sharing one data directory', () => {
    const f = fixture();
    expect(() => new ExecutionLedger(f.file)).toThrow(/Another Agent/);
    const now = Date.now(); vi.spyOn(Date,'now').mockReturnValue(now+31_000);
    const next = new ExecutionLedger(f.file);
    cleanups.push(() => next.close());
    expect(() => f.ledger.renew()).toThrow(/ownership lost/);
    expect(() => f.ledger.accept(task())).toThrow(/ownership lost/);
  });
  it('records an explicit local recovery as failure without executing or retrying a task', () => {
    const f = fixture(); const request = task();
    f.ledger.accept(request); f.ledger.emit(request.id,'unknown');
    f.ledger.saveProcess({ key: 'poc/dummy',taskId: request.id,identity: null,children: [],status: 'unknown' });
    f.ledger.resolveStopped('poc/dummy');
    expect(f.ledger.get(request.id)?.status).toBe('failed');
    expect(f.ledger.process('poc/dummy')?.status).toBe('stopped');
    expect(f.ledger.outbox().at(-1)?.result?.text).toContain('operator confirmed');
  });
});
