import { describe, expect, it, vi } from 'vitest';
import { checkDeepInfra, intentCases, parseDecision } from '../scripts/deepinfra-check.js';

const key = 'do-not-print-this-test-key';
const model = 'Qwen/Qwen3.6-35B-A3B';
describe('DeepInfra diagnostic without external requests', () => {
  it('sends only synthetic intent context, validates schema, and reports numeric usage', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(intentCases[0]!.expected) },finish_reason: 'stop' }],
      usage: { prompt_tokens: 100,completion_tokens: 20,estimated_cost: 0.0001 },
    }),{ status: 200 }));
    const report = await checkDeepInfra(key,model,intentCases.slice(0,1),request);
    expect(report.status).toBe('passed'); expect(report.authentication).toBe('accepted_for_inference');
    expect(report.usage.promptTokens).toBe(100);
    expect(JSON.stringify(report)).not.toContain(key);
    expect(request).toHaveBeenCalledOnce();
  });
  it('does not misclassify DNS failure as an invalid API key', async () => {
    const request = vi.fn(async () => { throw new Error(`private ${key}`,{ cause: { code: 'ENOTFOUND' } }); });
    const report = await checkDeepInfra(key,model,intentCases,request);
    expect(report.authentication).toBe('not_verified'); expect(report.status).toBe('network_failed');
    expect(report.networkCode).toBe('ENOTFOUND'); expect(JSON.stringify(report)).not.toContain(key);
  });
  it('stops after an authentication rejection without logging the provider error', async () => {
    const request = vi.fn(async () => new Response(`private ${key}`,{ status: 401 }));
    const report = await checkDeepInfra(key,model,intentCases,request);
    expect(report.authentication).toBe('rejected'); expect(request).toHaveBeenCalledOnce();
    expect(JSON.stringify(report)).not.toContain(key);
  });
  it('keeps schema failure separate from authentication and semantic mismatches', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{}' },finish_reason: 'stop' }] }),{ status: 200 }));
    const report = await checkDeepInfra(key,model,intentCases,request);
    expect(report.authentication).toBe('accepted_for_inference'); expect(report.status).toBe('model_response_invalid');
    expect(parseDecision('{"decision":"noop","action":"stop","target":"project"}')).toBeUndefined();
  });
  it('does not treat an unrelated HTTP 200 body as proof of valid inference authentication', async () => {
    const request = vi.fn(async () => new Response('{}',{ status: 200 }));
    const report = await checkDeepInfra(key,model,intentCases,request);
    expect(report.authentication).toBe('not_verified'); expect(report.status).toBe('invalid_api_response');
    expect(report.usage.estimatedCostUsd).toBeNull();
  });
  it('reports a dangerous negation mismatch instead of treating valid JSON as a safe intent', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ decision: 'action',action: 'stop',target: 'project' }) },finish_reason: 'stop' }] }),{ status: 200 }));
    const report = await checkDeepInfra(key,model,[intentCases[1]!],request);
    expect(report.status).toBe('intent_mismatch'); expect(report.cases[0]?.passed).toBe(false);
  });
});
