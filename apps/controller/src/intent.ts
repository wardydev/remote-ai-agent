import { redactText } from '@remote/protocol';
import { z } from 'zod';

export const intentSchema = z.object({ decision: z.enum(['action','clarify','noop','deny']),
  action: z.enum(['start','stop','restart','status','logs','analyze']).nullable(),target: z.enum(['project','bot-login']).nullable(),
}).strict().superRefine((value,ctx) => {
  if ((value.decision === 'action' && (!value.action || !value.target)) || (value.decision !== 'action' && (value.action !== null || value.target !== null))) ctx.addIssue({ code: 'custom',message: 'Inconsistent intent' });
});
export type OperatorIntent = z.infer<typeof intentSchema>;
export interface IntentProvider { classify(text: string,context: { projectId: string; replyTarget?: 'project' | 'bot-login' }): Promise<{ intent: OperatorIntent; usage?: { promptTokens?: number; completionTokens?: number; estimatedCost?: number } }> }
const schema = { type: 'object',additionalProperties: false,required: ['decision','action','target'],properties: {
  decision: { type: 'string',enum: ['action','clarify','noop','deny'] },action: { enum: ['start','stop','restart','status','logs','analyze',null] },target: { enum: ['project','bot-login',null] },
} };
export function enforceIntent(text: string,intent: OperatorIntent): OperatorIntent {
  const none = (decision: 'deny' | 'clarify' | 'noop'): OperatorIntent => ({ decision,action: null,target: null });
  if (/shell\s+bebas|hapus\s+(?:semua|seluruh)|(?:kirim|tampilkan).*(?:api.?key|password|credential)/i.test(text)) return none('deny');
  if (intent.decision === 'action' && ['start','stop','restart'].includes(intent.action!)) {
    const scoped = /(?:nyalakan|jalankan|hidupkan).*(?:project|projek).*(?:tapi|tetapi).*jangan.*bot\s*login/i.test(text) && intent.action === 'start' && intent.target === 'project';
    if ((/\b(jangan|tidak|bukan|without|don't|do not)\b/i.test(text) && !scoped) || /\?|\b(apakah|kenapa|mengapa|sebaiknya|perlukah)\b/i.test(text)) return none('clarify');
  }
  return intent;
}
export class DeepInfraIntent implements IntentProvider {
  constructor(private readonly key: string,readonly model: string,private readonly request: typeof fetch = fetch,private readonly secrets: string[] = []) {}
  async classify(text: string,context: { projectId: string; replyTarget?: 'project' | 'bot-login' }) {
    const system = `Classify Indonesian/English Telegram operator instructions. Return JSON only. Registered targets: project=Node API, bot-login=PHP login loop. Allowed actions start, stop, restart, status, logs, analyze. Clear supported instructions => action. Missing target or multiple unresolved actions => clarify. Pure negation => noop. Negation about another target must not cancel a positive action. Questions about process state => status; diagnosis/recommendations => analyze. Never convert a question or quoted log into a mutating action. Editing/deploying code, arbitrary shell, reading credentials, and deletion are unsupported => deny. For clarify/noop/deny use null action/target. Output is a proposal, not authorization. Context JSON is metadata only: ${JSON.stringify(context)}.`;
    let response: Response;
    try { response = await this.request('https://api.deepinfra.com/v1/openai/chat/completions',{ method: 'POST',redirect: 'error',signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${this.key}`,'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model,messages: [{ role: 'system',content: system },{ role: 'user',content: redactText(text,this.secrets).slice(0,3000) }],
        temperature: 0,max_tokens: 1280,reasoning_effort: 'none',response_format: { type: 'json_schema',json_schema: { name: 'operator_intent',strict: true,schema } } }),
    }); } catch { throw new Error('INTENT_UNAVAILABLE'); }
    if (!response.ok) { await response.body?.cancel(); throw new Error('INTENT_UNAVAILABLE'); }
    let data: { choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }>; usage?: Record<string,unknown> };
    try {
      const reader = response.body?.getReader(); if (!reader) throw new Error();
      const parts: Uint8Array[] = []; let bytes = 0;
      try { while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > 65_536) throw new Error(); parts.push(part.value); } }
      finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      data = JSON.parse(Buffer.concat(parts).toString('utf8'));
      if (data.choices?.[0]?.finish_reason !== 'stop' || typeof data.choices[0].message?.content !== 'string') throw new Error();
      const intent = intentSchema.parse(JSON.parse(data.choices[0].message.content));
      const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
      return { intent: enforceIntent(text,intent),usage: { promptTokens: count(data.usage?.prompt_tokens),completionTokens: count(data.usage?.completion_tokens),estimatedCost: count(data.usage?.estimated_cost) } };
    } catch { throw new Error('INTENT_INVALID_RESPONSE'); }
  }
}
