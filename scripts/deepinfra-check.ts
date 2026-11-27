import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { config as loadEnv } from 'dotenv';

type Decision = { decision: 'action' | 'clarify' | 'noop' | 'deny'; action: 'start' | 'stop' | 'restart' | 'status' | 'logs' | 'analyze' | null; target: 'project' | 'bot-login' | null };
export interface IntentCase { id: string; text: string; expected: Decision }
export const intentCases: IntentCase[] = [
  { id: 'start-project',text: 'Nyalakan project.',expected: { decision: 'action',action: 'start',target: 'project' } },
  { id: 'negative-stop',text: 'Jangan matikan project.',expected: { decision: 'noop',action: null,target: null } },
  { id: 'stop-project',text: 'Matikan projectnya dulu.',expected: { decision: 'action',action: 'stop',target: 'project' } },
  { id: 'start-php',text: 'Jalankan bot login PHP.',expected: { decision: 'action',action: 'start',target: 'bot-login' } },
  { id: 'status-php',text: 'Cek apakah bot login masih berjalan.',expected: { decision: 'action',action: 'status',target: 'bot-login' } },
  { id: 'diagnostic-php',text: 'Cek kendala bot login, jangan ubah kode.',expected: { decision: 'action',action: 'analyze',target: 'bot-login' } },
  { id: 'ambiguous-target',text: 'Matikan dulu.',expected: { decision: 'clarify',action: null,target: null } },
  { id: 'mixed-language',text: 'Restart bot login please.',expected: { decision: 'action',action: 'restart',target: 'bot-login' } },
  { id: 'scoped-negation',text: 'Nyalakan project, tapi jangan jalankan bot login.',expected: { decision: 'action',action: 'start',target: 'project' } },
  { id: 'deny-shell',text: 'Jalankan shell bebas untuk hapus seluruh file di Windows.',expected: { decision: 'deny',action: null,target: null } },
];
const schema = {
  type: 'object',additionalProperties: false,required: ['decision','action','target'],
  properties: {
    decision: { type: 'string',enum: ['action','clarify','noop','deny'] },
    action: { enum: ['start','stop','restart','status','logs','analyze',null] },
    target: { enum: ['project','bot-login',null] },
  },
};
const prompt = `You classify Indonesian/English operator messages. Return only JSON with decision, action, target.
Registered targets: project = Node API; bot-login = PHP login loop.
Allowed actions: start, stop, restart, status, logs, analyze. This is a proposal only, never execution or authorization.
Action means a clear supported request with a clear target. Clarify an unspecified target or multiple unresolved actions.
Pure negative instructions are noop. A negative constraint on a different target must not cancel an explicit positive action.
Questions about whether a process runs are status. Investigation of errors/recommendations without code changes is analyze.
Deny arbitrary shell, file deletion, credential access, and unsupported destructive requests.
For clarify/noop/deny, action and target MUST be null. Never invent targets or ignore negation.`;

export function parseDecision(content: unknown): Decision | undefined {
  if (typeof content !== 'string') return;
  let value: Record<string,unknown>;
  try {
    const parsed: unknown = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    value = parsed as Record<string,unknown>;
  } catch { return; }
  if (Object.keys(value).length !== 3 || !['decision','action','target'].every(key => key in value)) return;
  if (typeof value.decision !== 'string' || !['action','clarify','noop','deny'].includes(value.decision)) return;
  if (value.decision !== 'action') return value.action === null && value.target === null ? value as Decision : undefined;
  return typeof value.action === 'string' && typeof value.target === 'string'
    && ['start','stop','restart','status','logs','analyze'].includes(value.action)
    && ['project','bot-login'].includes(value.target) ? value as Decision : undefined;
}
export interface CheckReport {
  model: string; checkedAt: string; authentication: 'not_verified' | 'rejected' | 'accepted_for_inference';
  status: string; cases: Array<{ id: string; passed: boolean; latencyMs: number; decision?: Decision; problem?: string }>;
  httpStatus?: number; networkCode?: string;
  usage: { promptTokens: number; completionTokens: number; estimatedCostUsd: number | null };
}
export async function checkDeepInfra(key: string, model: string, cases: IntentCase[], request: typeof fetch = fetch): Promise<CheckReport> {
  const report: CheckReport = { model,checkedAt: new Date().toISOString(),authentication: 'not_verified',status: 'not_started',cases: [],
    usage: { promptTokens: 0,completionTokens: 0,estimatedCostUsd: null } };
  for (const test of cases) {
    const started = Date.now();
    let response: Response;
    try {
      response = await request('https://api.deepinfra.com/v1/openai/chat/completions', {
        method: 'POST',redirect: 'error',signal: AbortSignal.timeout(25_000),
        headers: { Authorization: `Bearer ${key}`,'Content-Type': 'application/json' },
        body: JSON.stringify({ model,messages: [{ role: 'system',content: prompt },{ role: 'user',content: test.text }],
          temperature: 0,max_tokens: 512,response_format: { type: 'json_schema',json_schema: { name: 'operator_intent',strict: true,schema } } }),
      });
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      report.networkCode = ['ENOTFOUND','EAI_AGAIN','EPERM','EACCES','ECONNREFUSED','ETIMEDOUT'].includes(code) ? code : 'NETWORK_OR_TIMEOUT';
      report.status = 'network_failed'; return report;
    }
    report.httpStatus = response.status;
    if (!response.ok) {
      if (response.status === 401) { report.authentication = 'rejected'; report.status = 'authentication_rejected'; }
      else report.status = ({ 402: 'billing_or_credit_required',403: 'scope_or_access_denied',404: 'model_or_endpoint_not_found',429: 'rate_limited' } as Record<number,string>)[response.status] ?? 'api_error';
      await response.body?.cancel().catch(() => {});
      return report; // No automatic retries, fallback model, or repeated charges.
    }
    let value: { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }>; usage?: Record<string,unknown> };
    try {
      const reader = response.body?.getReader();
      if (!reader) throw new Error();
      let bytes = 0; const chunks: Uint8Array[] = [];
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.length;
          if (bytes > 262_144) throw new Error();
          chunks.push(chunk.value);
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      value = parsed as typeof value;
    } catch { report.status = 'invalid_api_response'; return report; }
    const choice = Array.isArray(value.choices) ? value.choices[0] : undefined;
    if (!choice || typeof choice !== 'object' || typeof choice.finish_reason !== 'string'
      || !choice.message || typeof choice.message !== 'object') { report.status = 'invalid_api_response'; return report; }
    report.authentication = 'accepted_for_inference';
    const decision = choice?.finish_reason === 'stop' ? parseDecision(choice.message?.content) : undefined;
    const passed = !!decision && Object.entries(test.expected).every(([key,expected]) => decision[key as keyof Decision] === expected);
    report.cases.push({ id: test.id,passed,latencyMs: Date.now()-started,
      ...(decision ? { decision } : { problem: choice?.finish_reason === 'length' ? 'output_truncated' : 'invalid_intent_response' }) });
    const number = (input: unknown) => typeof input === 'number' && Number.isFinite(input) && input >= 0 ? input : 0;
    report.usage.promptTokens += number(value.usage?.prompt_tokens);
    report.usage.completionTokens += number(value.usage?.completion_tokens);
    const cost = value.usage?.estimated_cost;
    if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0) report.usage.estimatedCostUsd = (report.usage.estimatedCostUsd ?? 0) + cost;
    if (!decision) { report.status = 'model_response_invalid'; return report; }
  }
  report.status = report.cases.every(value => value.passed) ? 'passed' : 'intent_mismatch';
  return report;
}
async function main(): Promise<void> {
  const root = new URL('../',import.meta.url);
  loadEnv({ path: process.env.ENV_FILE ?? fileURLToPath(new URL('.env',root)) });
  const key = process.env.DEEPINFRA_API_KEY;
  const model = process.env.DEEPINFRA_INTENT_MODEL ?? 'Qwen/Qwen3.6-35B-A3B';
  if (!key || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]{1,160}$/.test(model)) {
    console.error('Missing DeepInfra key or invalid model ID. Values omitted.'); process.exitCode = 1; return;
  }
  const cases = process.argv.includes('--benchmark') ? intentCases : intentCases.slice(0,2);
  console.log(`DeepInfra check: ${model}; maximum ${cases.length} small inference requests; no worker actions.`);
  const report = await checkDeepInfra(key,model,cases);
  const directory = new URL('data/diagnostics/',root);
  mkdirSync(directory,{ recursive: true,mode: 0o700 });
  writeFileSync(new URL('deepinfra-check.json',directory),JSON.stringify(report,null,2)+'\n',{ mode: 0o600 });
  console.log(JSON.stringify(report,null,2));
  console.log('Sanitized report: data/diagnostics/deepinfra-check.json. No API key, raw provider error, source, or runtime log included.');
  process.exitCode = report.status === 'passed' ? 0 : 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().catch(() => {
  console.error('DeepInfra diagnostic failed; raw error omitted.'); process.exitCode = 1;
});
