import { describe, expect, it } from 'vitest';
import { observeManagedProcess } from '../apps/agent/src/process-observation.js';
import type { ManagedProcess, ProcessIdentity } from '../apps/agent/src/ledger.js';
const root: ProcessIdentity = { pid: 123,parentPid: 1,createdAt: 'original',executable: '/node' };
const child: ProcessIdentity = { pid: 456,parentPid: 123,createdAt: 'child',executable: '/node' };
const managed: ManagedProcess = { key: 'bot-check/api',taskId: 'test',status: 'unknown',identity: root,children: [child] };
describe('read-only process observations',() => {
  it('distinguishes missing identity from missing root and surviving children',() => {
    expect(observeManagedProcess({ ...managed,identity: null },[root]).text).toContain('PID_NOT_RECORDED');
    expect(observeManagedProcess(managed,[child]).text).toContain('ROOT_EXITED_CHILDREN_ALIVE');
    expect(observeManagedProcess(managed,[]).text).toContain('ROOT_NOT_FOUND_TREE_UNVERIFIED');
    expect(observeManagedProcess(managed,[]).processStatus).toBe('unknown');
  });
  it('never adopts a reused PID or treats absence as proof of a stopped tree',() => {
    expect(observeManagedProcess(managed,[{ ...root,createdAt: 'reused' }]).text).toContain('PID_IDENTITY_CHANGED');
    expect(observeManagedProcess(managed,[{ ...root,executable: '/different' }]).processStatus).toBe('unknown');
  });
  it('recognizes a verified root even if the ledger state is uncertain, without modifying evidence',() => {
    const previous = structuredClone(managed);
    expect(observeManagedProcess(managed,[root,child])).toEqual({ code: 'STATUS',processStatus: 'running',pid: 123 });
    expect(managed).toEqual(previous);
  });
  it('labels unmanaged and confirmed stopped records separately from manual process status',() => {
    expect(observeManagedProcess(undefined,[]).text).toContain('NOT_MANAGED');
    expect(observeManagedProcess({ ...managed,status: 'stopped' },[]).text).toContain('LEDGER_STOPPED');
  });
});
