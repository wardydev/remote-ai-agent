import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { approvalSignature, stopPlan, validApproval, redactText, type ScriptTask } from '../packages/protocol/src/index.js';
import { DeepInfraIntent, enforceIntent } from '../apps/controller/src/intent.js';
import { ScriptRegistry } from '../apps/agent/src/script-registry.js';
import { ExecutionLedger, type ProcessIdentity } from '../apps/agent/src/ledger.js';
import { WorkerLogs } from '../apps/agent/src/logs.js';
import { ScriptSupervisor } from '../apps/agent/src/supervisor.js';
import { CodexAnalysis, analysisArguments, analysisEnvironment, sourceEvidence } from '../apps/agent/src/analysis.js';
import { analysisFailure } from '../apps/agent/src/analysis-diagnostics.js';

const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(fn => fn()); vi.unstubAllEnvs(); });
function fixture(takeoverConfirmed = true) {
  const directory = mkdtempSync(path.join(os.tmpdir(),'remote-ai-'));
  cleanup.push(() => rmSync(directory,{ recursive: true,force: true }));
  const executable = realpathSync(process.execPath);
  const file = path.join(directory,'registry.json');
  writeFileSync(path.join(directory,'bot-login.php'),`<?php $appkey = 'private-application-key'; $password = 'private-password'; echo 'safe';`);
  const config = { configRevision: 1,allowedExecutables: [executable],projects: [{ id: 'bot-check',name: 'Bot',path: directory,takeoverConfirmed,
    analysis: { enabled: true,sourceFiles: ['bot-login.php'],timeoutMs: 10000 },scripts: [
      { id: 'api',role: 'api',executable,args: ['api.js'],workingDirectory: directory,type: 'long-running',dependsOn: [],health: { url: 'http://127.0.0.1:4567/health',port: 4567,startupTimeoutMs: 1000 } },
      { id: 'bot-login',role: 'bot-login',executable,args: ['bot-login.php'],workingDirectory: directory,type: 'long-running',dependsOn: ['api'] },
    ] }] };
  writeFileSync(file,JSON.stringify(config));
  const registry = new ScriptRegistry(file); const ledger = new ExecutionLedger(':memory:'); cleanup.push(() => ledger.close());
  const logs = new WorkerLogs(path.join(directory,'logs'),['known-sensitive-value']);
  let list: ProcessIdentity[] = []; let ports: number[] = []; let healthy = true;
  const stopped: number[] = [];
  const inspector = { list: vi.fn(async () => list),listeningPids: vi.fn(async () => ports),stopTree: vi.fn(async (root: ProcessIdentity) => { stopped.push(root.pid); list = list.filter(value => value.pid !== root.pid); if (root.pid === 100) ports = []; }) };
  const launch = vi.fn((_exe: string,args: readonly string[]) => {
    const pid = args[0] === 'api.js' ? 100 : 200;
    list.push({ pid,parentPid: 1,createdAt: 'created-'+pid,executable }); if (pid === 100) ports = [pid];
    const child = Object.assign(new EventEmitter(),{ pid,exitCode: null,unref: vi.fn() }); queueMicrotask(() => child.emit('spawn')); return child;
  });
  const secret = 'local-secret';
  const supervisor = new ScriptSupervisor(registry,ledger,logs,secret,inspector,launch as unknown as typeof spawn,async () => healthy);
  function task(action: ScriptTask['payload']['action'],scriptId = 'api'): ScriptTask {
    const task: ScriptTask = { id: randomUUID(),actorId: '123',expiresAt: new Date(Date.now()+120000).toISOString(),payload: { action,projectId: 'bot-check',scriptId,lines: 50,configRevision: registry.snapshot.configRevision,
      ...(['stop','restart'].includes(action) ? { plan: stopPlan(registry.snapshot,'bot-check',scriptId) } : {}),...(action === 'analyze' ? { prompt: 'Kenapa bot lambat?' } : {}) } };
    if (['stop','restart'].includes(action)) { task.approval = { id: randomUUID(),expiresAt: task.expiresAt,signature: '0'.repeat(64) }; task.approval.signature = approvalSignature(task,secret); }
    return task;
  }
  return { directory,file,config,registry,ledger,logs,executable,inspector,supervisor,launch,task,secret,stopped,
    setPorts(value: number[]) { ports = value; },setList(value: ProcessIdentity[]) { list = value; },setHealthy(value: boolean) { healthy = value; } };
}
describe('AI intent boundaries', () => {
  it('requests strict JSON with sanitized input and returns numeric usage only',async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop',message: { content: JSON.stringify({ decision: 'action',action: 'start',target: 'project' }) } }],usage: { prompt_tokens: 10,completion_tokens: 20,estimated_cost: .001,secret: 'hidden' } })));
    const provider = new DeepInfraIntent('test-key','Qwen/Qwen3.6-35B-A3B',request as typeof fetch,['private-application-key']);
    const result = await provider.classify('nyalakan projek private-application-key',{ projectId: 'bot-check' });
    const options = request.mock.calls[0] as unknown as [string,RequestInit];
    expect(String(options[1].body)).not.toContain('private-application-key');
    expect(JSON.parse(String(options[1].body)).response_format.json_schema.strict).toBe(true);
    expect(result.intent.action).toBe('start'); expect(result.usage).toEqual({ promptTokens: 10,completionTokens: 20,estimatedCost: .001 });
  });
  it.each(['apakah perlu restart bot login?','kenapa bot login mati'])('does not turn questions/negation into mutation: %s',text => {
    expect(enforceIntent(text,{ decision: 'action',action: 'stop',target: 'project' }).decision).toBe('clarify');
  });
  it('preserves a clear API-only start with negation about PHP',() => {
    expect(enforceIntent('nyalakan projek tapi jangan bot login',{ decision: 'action',action: 'start',target: 'project' }).action).toBe('start');
  });
  it('rejects HTTP errors, malformed schemas and truncated responses',async () => {
    for (const response of [new Response('denied',{ status: 401 }),new Response(JSON.stringify({ choices: [{ finish_reason: 'length',message: { content: '{}' } }] })),new Response(JSON.stringify({ choices: [{ finish_reason: 'stop',message: { content: '{"decision":"action","action":"exec","target":"project"}' } }] }))]) {
      await expect(new DeepInfraIntent('key','model',async () => response).classify('run',{ projectId: 'p' })).rejects.toThrow(/INTENT_/);
    }
  });
  it('sends original request and clarification as separate turns, not in the system metadata',async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop',message: { content: JSON.stringify({ decision: 'clarify',action: null,target: null }) } }] })));
    const provider = new DeepInfraIntent('test-key','model',request as typeof fetch,['private-application-key']);
    const result = await provider.classify('project API',{ projectId: 'bot-check',clarification: { request: 'nyalakan',answer: 'project API' } });
    expect(result.intent).toEqual({ decision: 'action',action: 'start',target: 'project' });
    const [,options] = request.mock.calls[0] as unknown as [string,RequestInit]; const body = JSON.parse(String(options.body));
    expect(body.messages.map((entry: { role: string }) => entry.role)).toEqual(['system','user','assistant','user']);
    expect(body.messages[1].content).toBe('nyalakan'); expect(body.messages[3].content).toBe('project API'); expect(body.messages[0].content).not.toContain('"clarification"');
  });
});
describe('API/PHP dependency and ownership',() => {
  it('refuses a second API on a manually occupied port and refuses PHP without an owned API',async () => {
    const f = fixture(); f.setPorts([50596]); const api = f.task('start'); const php = f.task('start','bot-login');
    await f.supervisor.execute(api); await f.supervisor.execute(php);
    expect(f.ledger.get(api.id)?.result?.code).toBe('PORT_IN_USE'); expect(f.ledger.get(php.id)?.result?.code).toBe('DEPENDENCY_NOT_READY'); expect(f.launch).not.toHaveBeenCalled();
  });
  it('requires explicit local takeover confirmation',async () => {
    const f = fixture(false); const task = f.task('start'); await f.supervisor.execute(task);
    expect(f.ledger.get(task.id)?.result?.code).toBe('TAKEOVER_REQUIRED'); expect(f.launch).not.toHaveBeenCalled();
  });
  it('binds cascade order into approval and restarts only API',async () => {
    const f = fixture(); await f.supervisor.execute(f.task('start')); await f.supervisor.execute(f.task('start','bot-login'));
    const task = f.task('restart'); expect(task.payload.plan).toEqual(['bot-login','api']);
    const changed = structuredClone(task); changed.payload.plan = ['api']; expect(validApproval(changed,f.secret)).toBe(false);
    await f.supervisor.execute(task); expect(f.stopped).toEqual([200,100]); expect(f.launch).toHaveBeenCalledTimes(3);
    expect(f.ledger.process('bot-check/bot-login')?.status).toBe('stopped'); expect(f.ledger.get(task.id)?.result?.code).toBe('STARTED');
  });
  it('leaves API untouched when stopping PHP cannot be verified',async () => {
    const f = fixture(); await f.supervisor.execute(f.task('start')); await f.supervisor.execute(f.task('start','bot-login'));
    f.inspector.stopTree.mockRejectedValue(new Error('unverified'));
    const task = f.task('stop'); await f.supervisor.execute(task);
    expect(f.inspector.stopTree).toHaveBeenCalledTimes(1); expect(f.ledger.get(task.id)?.status).toBe('unknown'); expect(f.ledger.process('bot-check/api')?.status).toBe('running');
  });
  it('checks health and port ownership again before starting PHP',async () => {
    const f = fixture(); await f.supervisor.execute(f.task('start')); f.setPorts([50596]);
    const php = f.task('start','bot-login'); await f.supervisor.execute(php);
    expect(f.ledger.get(php.id)?.result?.code).toBe('DEPENDENCY_NOT_READY'); expect(f.launch).toHaveBeenCalledTimes(1);
  });
  it('keeps a verified PID status when the separate health/port inspection fails',async () => {
    const f = fixture(); await f.supervisor.execute(f.task('start'));
    f.inspector.listeningPids.mockRejectedValue(new Error('OS inspection denied'));
    const task = f.task('status'); await f.supervisor.execute(task);
    expect(f.ledger.get(task.id)?.status).toBe('completed'); expect(f.ledger.get(task.id)?.result?.processStatus).toBe('running');
    expect(f.ledger.get(task.id)?.result?.text).toContain('HEALTH_INSPECTION_FAILED');
  });
  it('preserves the missing-root diagnostic when formatting a status result',async () => {
    const f = fixture(); await f.supervisor.execute(f.task('start')); f.setList([]); f.setPorts([]);
    const task = f.task('status'); await f.supervisor.execute(task);
    expect(f.ledger.get(task.id)?.status).toBe('unknown'); expect(f.ledger.get(task.id)?.result?.text).toContain('ROOT_NOT_FOUND_TREE_UNVERIFIED');
  });
});
describe('Codex isolated evidence',() => {
  it('redacts PHP assignment secrets, email and proxy credentials, and rejects source symlinks outside project',() => {
    const f = fixture(); const evidence = sourceEvidence(f.registry,'bot-check',[]);
    expect(evidence.files['bot-login.php']).not.toContain('private-application-key'); expect(evidence.files['bot-login.php']).not.toContain('private-password');
    expect(redactText('https://user:pass@example.com a@example.com')).not.toContain('user:pass');
    const outside = mkdtempSync(path.join(os.tmpdir(),'remote-outside-')); cleanup.push(() => rmSync(outside,{ recursive: true,force: true }));
    writeFileSync(path.join(outside,'source.php'),'secret'); rmSync(path.join(f.directory,'bot-login.php')); symlinkSync(path.join(outside,'source.php'),path.join(f.directory,'bot-login.php'));
    expect(() => sourceEvidence(f.registry,'bot-check',[])).toThrow('escapes');
  });
  it('disables shell, web, plugins and subagents without bypassing approvals and removes provider env secrets',() => {
    const args = analysisArguments().join(' '); expect(args).toContain('features.shell_tool=false'); expect(args).toContain('web_search="disabled"'); expect(args).toContain('features.multi_agent=false'); expect(args).not.toContain('dangerously');
    vi.stubEnv('DEEPINFRA_API_KEY','secret'); vi.stubEnv('AGENT_TOKEN','secret'); vi.stubEnv('NODE_OPTIONS','--require injected');
    expect(analysisEnvironment()).not.toHaveProperty('DEEPINFRA_API_KEY'); expect(analysisEnvironment()).not.toHaveProperty('AGENT_TOKEN'); expect(analysisEnvironment()).not.toHaveProperty('NODE_OPTIONS');
  });
  it('passes sanitized evidence on stdin in a separate cwd, saves actor-scoped follow-up context',async () => {
    const f = fixture(); const inputs: string[] = []; const cwds: string[] = [];
    const launch = vi.fn((_exe: string,_args: readonly string[],options: { cwd: string }) => {
      cwds.push(options.cwd); const stdin = new PassThrough(); const stdout = new PassThrough();
      stdin.on('data',chunk => inputs.push(chunk.toString()));
      const child = Object.assign(new EventEmitter(),{ pid: 321,stdin,stdout,stderr: new PassThrough() });
      setTimeout(() => { stdout.write(JSON.stringify({ type: 'item.completed',item: { type: 'agent_message',text: 'Periksa timeout. known-sensitive-value' } })+'\n'); child.emit('close',0); },10);
      return child;
    });
    f.setList([{ pid: 321,parentPid: 1,executable: f.executable,createdAt: 'now' }]);
    const runner = new CodexAnalysis(f.registry,f.ledger,f.logs,f.directory,['known-sensitive-value'],f.executable,f.inspector,launch as unknown as typeof spawn);
    for (const actor of ['123','123','456']) {
      const task = f.task('analyze','bot-login'); task.actorId = actor; f.ledger.accept(task); f.ledger.emit(task.id,'running');
      const result = await runner.run(task); f.ledger.emit(task.id,'completed',result);
      expect(result.code).toBe('ANALYSIS_COMPLETED'); expect(result.text).not.toContain('known-sensitive-value');
    }
    expect(cwds.every(cwd => cwd !== f.directory && cwd.startsWith(path.join(f.directory,'analysis')))).toBe(true);
    expect(inputs.join('')).not.toContain('private-application-key'); expect(JSON.parse(inputs[1]!).previousSummary).toContain('Periksa timeout'); expect(JSON.parse(inputs[2]!).previousSummary).toBeUndefined();
  });
  it('cancels only the verified analysis process, not worker processes or another actor request',async () => {
    const f = fixture(); let child: EventEmitter;
    const launch = vi.fn(() => { child = Object.assign(new EventEmitter(),{ pid: 321,stdin: new PassThrough(),stdout: new PassThrough(),stderr: new PassThrough() }); return child; });
    f.setList([{ pid: 321,parentPid: 1,executable: f.executable,createdAt: 'now' }]);
    const runner = new CodexAnalysis(f.registry,f.ledger,f.logs,f.directory,[],f.executable,f.inspector,launch as unknown as typeof spawn);
    const task = f.task('analyze','bot-login'); f.ledger.accept(task); f.ledger.emit(task.id,'running');
    const work = runner.run(task); await new Promise(resolve => setTimeout(resolve,20));
    runner.cancel(task.id,'456'); expect(f.inspector.stopTree).not.toHaveBeenCalled(); runner.cancel(task.id,'123');
    expect((await work).code).toBe('ANALYSIS_CANCELLED'); expect(f.stopped).toEqual([321]);
  });
  it('does not replay a crashed analysis or kill a reused PID',async () => {
    const f = fixture(); const task = f.task('analyze','bot-login'); f.ledger.accept(task); f.ledger.emit(task.id,'unknown');
    f.ledger.analysisJob(task.id,{ directory: path.join(f.directory,'analysis','turn-old'),identity: { pid: 321,parentPid: 1,executable: f.executable,createdAt: 'old' } });
    f.setList([{ pid: 321,parentPid: 1,executable: f.executable,createdAt: 'new' }]);
    const runner = new CodexAnalysis(f.registry,f.ledger,f.logs,f.directory,[],f.executable,f.inspector);
    await runner.recover(); expect(f.inspector.stopTree).not.toHaveBeenCalled(); expect(f.ledger.get(task.id)?.result?.code).toBe('ANALYSIS_INTERRUPTED');
  });
  it('reads a final JSONL event without a trailing newline',async () => {
    const f = fixture();
    const launch = vi.fn(() => {
      const stdout = new PassThrough(); const child = Object.assign(new EventEmitter(),{ pid: 321,stdin: new PassThrough(),stdout,stderr: new PassThrough() });
      setTimeout(() => { const data = Buffer.from(JSON.stringify({ type: 'item.completed',item: { type: 'agent_message',text: 'Laporan selesai ✓' } })); stdout.write(data.subarray(0,data.length-3)); stdout.write(data.subarray(data.length-3)); child.emit('close',0); },5); return child;
    });
    f.setList([{ pid: 321,parentPid: 1,executable: f.executable,createdAt: 'now' }]);
    const runner = new CodexAnalysis(f.registry,f.ledger,f.logs,f.directory,[],f.executable,f.inspector,launch as unknown as typeof spawn);
    const task = f.task('analyze','bot-login'); f.ledger.accept(task); f.ledger.emit(task.id,'running');
    expect(await runner.run(task)).toEqual({ code: 'ANALYSIS_COMPLETED',text: 'Laporan selesai ✓' });
  });
  it('surfaces safe categories from stderr and turn.failed events, ignoring intermediate agent messages',async () => {
    const f = fixture();
    const launch = vi.fn(() => {
      const stdout = new PassThrough(); const stderr = new PassThrough(); const child = Object.assign(new EventEmitter(),{ pid: 321,stdin: new PassThrough(),stdout,stderr });
      setTimeout(() => {
        stdout.write(JSON.stringify({ type: 'item.completed',item: { type: 'agent_message',text: 'Saya akan membaca evidence.' } })+'\n');
        stdout.write(JSON.stringify({ type: 'turn.failed',error: { message: '429 usage limit reached private-application-key' } }));
        stderr.write('Bearer totally-new-secret\n'); child.emit('close',0);
      },5); return child;
    });
    f.setList([{ pid: 321,parentPid: 1,executable: f.executable,createdAt: 'now' }]);
    const runner = new CodexAnalysis(f.registry,f.ledger,f.logs,f.directory,[],f.executable,f.inspector,launch as unknown as typeof spawn);
    const task = f.task('analyze','bot-login'); f.ledger.accept(task); f.ledger.emit(task.id,'running');
    const result = await runner.run(task); expect(result.code).toBe('ANALYSIS_FAILED'); expect(result.text).toContain('RATE_LIMIT'); expect(result.exitCode).toBe(0);
    expect(JSON.stringify(result)).not.toContain('private-application-key'); expect(JSON.stringify(result)).not.toContain('totally-new-secret');
  });
  it('terminates verified Codex on output overflow and reports the specific limit',async () => {
    const f = fixture();
    const launch = vi.fn(() => {
      const stdout = new PassThrough(); const child = Object.assign(new EventEmitter(),{ pid: 321,stdin: new PassThrough(),stdout,stderr: new PassThrough() });
      setTimeout(() => stdout.write(Buffer.alloc(1_048_577,120)),5); return child;
    });
    f.setList([{ pid: 321,parentPid: 1,executable: f.executable,createdAt: 'now' }]);
    const runner = new CodexAnalysis(f.registry,f.ledger,f.logs,f.directory,[],f.executable,f.inspector,launch as unknown as typeof spawn);
    const task = f.task('analyze','bot-login'); f.ledger.accept(task); f.ledger.emit(task.id,'running');
    const result = await runner.run(task); expect(result.code).toBe('ANALYSIS_FAILED'); expect(result.text).toContain('OUTPUT_LIMIT'); expect(f.stopped).toEqual([321]); expect(f.ledger.analysisJob(task.id)).toBeUndefined();
  });
});
describe('safe Codex diagnostics',() => {
  it.each([
    ['error: unexpected argument \'--strict-config\' found','CONFIGURATION'],
    ['Error loading config: unknown field `shell_tool`','CONFIGURATION'],
    ['401 Unauthorized token expired','AUTHENTICATION'],
    ['quota exceeded 429','RATE_LIMIT'],['blocked by policy','POLICY'],['stream disconnected: connection reset','NETWORK'],
    ['unrecognized opaque failure','PROCESS_EXIT'],
  ])('classifies %s without publishing raw text',(diagnostics,category) => {
    const result = analysisFailure({ exitCode: 1,diagnostics: diagnostics+'\nraw-private-secret secret=https://user:pass@internal/' });
    expect(result.text).toContain('Diagnostik: '+category); expect(result.text).not.toContain('raw-private-secret'); expect(result.text).not.toContain('user:pass');
  });
  it('does not publish an arbitrary secret masquerading as a config-field name',() => {
    expect(analysisFailure({ exitCode: 1,diagnostics: 'unknown field `secret123456789`' }).text).not.toContain('secret123456789');
  });
});

describe('spoken matching context sent to the single intent model',()=>{
 it('supplies current registered matches and the actual clarification question',async()=>{
  const request=vi.fn(async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({decision:'clarify',action:null,target:null})}}]})));
  const provider=new DeepInfraIntent('test-key','model',request as typeof fetch);
  const context={projectId:'bot-check',scripts:[{id:'api',role:'api'},{id:'multi-check',name:'Multi Check'}],clarification:{request:'multicek',answer:'jalankan',question:'Multi Check ingin dijalankan atau dicek statusnya?'}};
  const response=await provider.classify('jalankan',context);expect(response.intent).toEqual({decision:'action',action:'start',target:'multi-check'});
  const [,options]=request.mock.calls[0] as unknown as [string,RequestInit];const body=JSON.parse(String(options.body));
  expect(body.messages[2].content).toBe(context.clarification.question);expect(body.messages[1].content).toBe('multicek');expect(body.messages[3].content).toBe('jalankan');expect(request).toHaveBeenCalledOnce();
  await provider.classify('cek status multicek',{projectId:'bot-check',scripts:context.scripts});
  const second=JSON.parse(String((request.mock.calls[1] as unknown as [string,RequestInit])[1].body));expect(second.messages[0].content).toContain('"matchedTargets":["multi-check"]');
 });
});
