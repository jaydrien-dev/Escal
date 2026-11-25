// The one place that talks to a language model: OpenRouter, with the model named in LLM_MODEL (founder, 4 Nov 2026; no direct
// Anthropic use). Set OPENROUTER_API_KEY and LLM_MODEL. Whatever model is chosen must pass the evaluation harness for its tasks
// before it is trusted (CLAUDE.md). It never decides anything typed (routing, classification, confidence, risk): Jev does.
// No SDK, so no new dependency.

import { AsyncLocalStorage } from 'node:async_hooks';

// What to record as the model version on audit entries and outputs. Throws when the setup is incomplete, so a missing model
// can never be recorded as some other model.
// A business may think with another model than the host's default (config/models.ts). It is kept per request or background pass, so one
// business's choice never reaches another's work: the store is entered right after sign-in and at the start of each business's pass.
const chosen = new AsyncLocalStorage<{ id?: string }>();
export const useModel = (id: string | undefined): void => chosen.enterWith({ id });
export const withModel = <T>(id: string | undefined, fn: () => T): T => chosen.run({ id }, fn);
export function modelName(): string {
  const m = chosen.getStore()?.id || process.env.LLM_MODEL?.trim();
  if (!m) throw new Error('LLM_MODEL is not set');
  return m;
}

// A PDF or a picture sent along with the text. The chosen model must be able to read it: OpenRouter reads PDFs for any model,
// but a picture needs a model that can see.
export interface Media { kind: 'pdf' | 'image'; bytes: Buffer; mediaType?: string }

// The model used its whole allowance (a long message, or a model that thinks a lot) and left nothing usable. Said plainly, never as "unreachable".
export class CutOffError extends Error {}

// strict: a reply that was cut short is an error, not a half answer (a workflow draft needs the whole definition). effort: less thinking, more answer.
// How hard the model thinks before it answers. A call can ask for a level; otherwise LLM_EFFORT (low, medium or high) applies to every call, so
// the whole team can be made to think harder by one setting. More thinking costs more tokens and time, and the thinking counts toward the reply's room.
const LEVELS = ['low', 'medium', 'high'];
const effortOf = (asked?: string): string | undefined => asked ?? (LEVELS.includes(process.env.LLM_EFFORT ?? '') ? process.env.LLM_EFFORT : undefined);

// What each model costs per token (for comparing models, evals/models.ts). The provider's own list; nothing else uses it.
export async function modelPrices(): Promise<Record<string, { input: number; output: number }>> {
  const list = (await (await fetch(`${process.env.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1'}/models`)).json()) as { data: { id: string; pricing: { prompt: string; completion: string } }[] };
  return Object.fromEntries(list.data.map((m) => [m.id, { input: Number(m.pricing.prompt), output: Number(m.pricing.completion) }]));
}

// Tokens used so far in this process, for comparing models by cost (evals/models.ts). Nothing else reads it.
// A local server (LLM_BASE_URL set: Ollama, vLLM and the like) needs no OpenRouter key; the hosted default still does.
const apiKey = (): string => {
  const k = process.env.OPENROUTER_API_KEY;
  if (k) return k;
  if (process.env.LLM_BASE_URL) return 'local';
  throw new Error('OPENROUTER_API_KEY is not set');
};
export const meter = { calls: 0, input: 0, output: 0 };

export async function complete(o: { system?: string; user: string; maxTokens: number; media?: Media; strict?: boolean; effort?: 'low' | 'medium' | 'high' }): Promise<string> {
  const key = apiKey();
  const model = modelName();
  const m = o.media;
  const content = !m ? o.user : [
    m.kind === 'pdf'
      ? { type: 'file', file: { filename: 'document.pdf', file_data: `data:application/pdf;base64,${m.bytes.toString('base64')}` } }
      : { type: 'image_url', image_url: { url: `data:${m.mediaType ?? 'image/png'};base64,${m.bytes.toString('base64')}` } },
    { type: 'text', text: o.user },
  ];
  // Portability guard: defaults to OpenRouter; an on-prem OpenAI-compatible server can be set later without a code change.
  const res = await fetch(`${process.env.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1'}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(modelTimeout()), // a model call that never answers must end, not hang the job for ever (found live, 22 Nov)
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: o.maxTokens, ...(effortOf(o.effort) && { reasoning: { effort: effortOf(o.effort) } }), messages: [...(o.system ? [{ role: 'system', content: o.system }] : []), { role: 'user', content }] }),
  });
  if (!res.ok) throw new Error(`model request failed: HTTP ${res.status}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string }; finish_reason?: string }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  meter.calls++; meter.input += body.usage?.prompt_tokens ?? 0; meter.output += body.usage?.completion_tokens ?? 0;
  const text = body.choices?.[0]?.message?.content?.trim() ?? '';
  if ((o.strict && body.choices?.[0]?.finish_reason === 'length') || (!text && body.choices?.[0]?.finish_reason === 'length')) throw new CutOffError('the model ran out of room');
  return text;
}

// --- A turn with tools (helpers that work in a loop) -----------------------------------------------------------------------------------
// One model call in a conversation where the model may ask for tools. The runtime (agents/runtime.ts) owns the loop; this only makes one call
// and says what came back. Same model, same key as everything else: LLM_MODEL through OpenRouter.
export interface ToolSpec { name: string; description: string; parameters: object }
export type ChatMsg =
  | { role: 'user' | 'system'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export interface ModelTurn { content: string; toolCalls: { id: string; name: string; args: Record<string, unknown>; bad?: boolean }[] }
const modelTimeout = () => Number(process.env.LLM_TIMEOUT_MS) || 240_000;
export type Brain = (req: { system: string; messages: ChatMsg[]; tools: ToolSpec[]; maxTokens: number }) => Promise<ModelTurn>;

export const llmBrain: Brain = async ({ system, messages, tools, maxTokens }) => {
  const key = apiKey();
  const res = await fetch(`${process.env.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1'}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(modelTimeout()), // a model call that never answers must end, not hang the job for ever (found live, 22 Nov)
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: modelName(), max_tokens: maxTokens, ...(effortOf() && { reasoning: { effort: effortOf() } }), messages: [{ role: 'system', content: system }, ...messages], tools: tools.map((t) => ({ type: 'function', function: t })), tool_choice: 'auto' }),
  });
  if (!res.ok) throw new Error(`model request failed: HTTP ${res.status}`);
  const body = (await res.json()) as { choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] }; finish_reason?: string }[] };
  const c = body.choices?.[0];
  if (c?.finish_reason === 'length' && !c.message?.content && !c.message?.tool_calls?.length) throw new CutOffError('the model ran out of room');
  return {
    content: c?.message?.content?.trim() ?? '',
    toolCalls: (c?.message?.tool_calls ?? []).map((t) => {
      try { return { id: t.id, name: t.function.name, args: JSON.parse(t.function.arguments || '{}') as Record<string, unknown> }; }
      catch { return { id: t.id, name: t.function.name, args: {}, bad: true }; } // arguments that are not valid JSON are told back to the model
    }),
  };
};

// Reads the JSON out of a model's reply, forgiving the usual slips: a code fence, words around it, curly quotes, a trailing comma. It takes the first
// complete object or array. A reply that still is not JSON gives null, never an error, so a typed reader falls back to "not read" instead of failing.
export function readJson(reply: string): unknown {
  const text = reply.replace(/```(?:json)?/gi, ' ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  let from = 0;
  for (;;) {
    const start = text.slice(from).search(/[[{]/);
    if (start < 0) return null;
    const open = from + start;
    let depth = 0, inStr = false;
    for (let i = open; i < text.length; i++) {
      const ch = text[i];
      if (inStr) { if (ch === '\\') i++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        if (--depth === 0) {
          try { return JSON.parse(text.slice(open, i + 1).replace(/,\s*([}\]])/g, '$1')); } catch { break; }
        }
      }
    }
    if (depth > 0) return null; // it never closed: the reply was cut short, and anything inside it is a fragment, not an answer
    from = open + 1; // it closed but was not JSON: look at the next opening bracket
  }
}

// Reads a quote request into typed fields. It never chooses a price: an item on the price list must be exactly one of the known items (the caller matches it to a price
// on record), and a one-off (something not on the list, founder, 13 Nov 2026) copies only what the person wrote: what it is and the price and cost they said. Anything it is unsure of it leaves out.
export const llmQuoter = async (text: string, items: string[]) => {
  const out = await complete({ user: `Read this request to prepare a quote. Items on the price list: ${JSON.stringify(items)}.
Reply JSON only: {"lines":[...]}. One entry per thing to quote.
For something ON the price list: {"item":"<exactly one price-list item>","quantity":<number, leave out if not said>,"markup":<share over cost, 12% is 0.12, leave out if not said>,"sell":<price per unit, leave out if not said>}.
For something NOT on the price list (a one-off): {"custom":"<what it is, in the person's own words and short, keeping the details they gave such as size, weight, place or date>","quantity":<number, 1 for a single job, leave out if not said>,"sell":<the price they want to charge, only if written>,"cost":<what it costs them, only if written>,"currency":"<3-letter currency code, only if written>"}.
If the person says what currency the whole quote should be in (for example "in MYR"), add "currency":"<3-letter code>" next to "lines"; otherwise leave it out.
Use only numbers written in the request. Never work out, estimate or guess a price. If it is not a request for a quote, reply {"lines":[]}.
Request: ${text}`, maxTokens: 3000, effort: 'low' });
  const parsed = readJson(out) as { lines?: unknown; currency?: unknown } | null;
  if (!parsed || typeof parsed !== 'object') return null;
  const lines = (Array.isArray(parsed.lines) ? parsed.lines : []) as { item?: unknown; custom?: unknown; quantity?: unknown; markup?: unknown; sell?: unknown; cost?: unknown; currency?: unknown }[];
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : undefined);
  const cost = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined); // a cost of nothing is allowed
  const out2: { item: string; custom?: boolean; quantity?: number; markup?: number; sell?: number; cost?: number; currency?: string }[] = [];
  for (const l of lines) {
    if (typeof l.item === 'string' && items.includes(l.item)) out2.push({ item: l.item, quantity: num(l.quantity), markup: num(l.markup), sell: num(l.sell) });
    else if (typeof l.custom === 'string' && l.custom.trim()) out2.push({ item: l.custom.trim().replace(/\s+/g, ' ').slice(0, 200), custom: true, quantity: num(l.quantity), sell: num(l.sell), cost: cost(l.cost), currency: typeof l.currency === 'string' && /^[A-Za-z]{3}$/.test(l.currency) ? l.currency.toUpperCase() : undefined });
  }
  return { lines: out2, ...(typeof parsed.currency === 'string' && /^[A-Za-z]{3}$/.test(parsed.currency) ? { currency: parsed.currency.toUpperCase() } : {}) };
};

// Reads who the client is from a conversation. It only copies a name that was written; it never guesses one.
export const llmClientReader = async (text: string): Promise<{ name?: string } | null> => {
  const out = await complete({ user: `Below is a conversation with a business owner about one client or customer. Reply JSON only: {"name":"<the client's name, a person or a company, exactly as written; leave the field out if no name was given>"}. Never guess.

${text}`, maxTokens: 1000, strict: true, effort: 'low' });
  const parsed = readJson(out) as { name?: unknown } | null;
  if (!parsed || typeof parsed !== 'object') return null;
  const name = parsed.name;
  // An email address is how to reach a client, never their name (a smaller model sometimes copies it into the name).
  return typeof name === 'string' && name.trim() && !name.includes('@') ? { name: name.trim() } : {};
};

// Reads what a person wants from the suppliers: the item and, if said, how many. The platform checks the item really appears in what the person wrote.
export const llmRfqReader = async (text: string): Promise<{ item?: string; quantity?: number } | null> => {
  const out = await complete({ user: `A business owner asks about what suppliers charge for something. Reply JSON only: {"item":"<the item or product asked about, exactly as written, or null>","quantity":<the number wanted as a JSON number, or null>}. Never guess.

${text}`, maxTokens: 500, strict: true, effort: 'low' });
  const p = readJson(out) as { item?: unknown; quantity?: unknown } | null;
  if (!p || typeof p !== 'object') return null;
  return { ...(typeof p.item === 'string' && p.item.trim() && { item: p.item.trim() }), ...(typeof p.quantity === 'number' && Number.isFinite(p.quantity) && { quantity: p.quantity }) };
};

// One plain question to the model for a typed reader that parses the answer itself (the Secretary's minutes). Strict: a cut-off answer is an error.
export const llmAsk = (prompt: string) => complete({ user: prompt, maxTokens: 8000, strict: true });

// For `npm run doctor`: does the provider accept this key, how much credit is left, is there a cap on the key, and does the model exist. Reads only.
export async function llmStatus(key: string, model?: string): Promise<{ accepted: boolean; status: number; creditLeft: number | null; cap: number | null; modelKnown: boolean | null }> {
  const base = process.env.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1', h = { authorization: `Bearer ${key}` }, signal = () => AbortSignal.timeout(8000);
  const r = await fetch(`${base}/key`, { headers: h, signal: signal() });
  if (!r.ok) return { accepted: false, status: r.status, creditLeft: null, cap: null, modelKnown: null };
  const k = (await r.json().catch(() => ({}))) as { data?: { limit?: number | null } };
  const c = (await (await fetch(`${base}/credits`, { headers: h, signal: signal() })).json().catch(() => ({}))) as { data?: { total_credits?: number; total_usage?: number } };
  const m = model ? ((await (await fetch(`${base}/models`, { signal: signal() })).json().catch(() => ({}))) as { data?: { id: string }[] }).data : undefined;
  return { accepted: true, status: 200, creditLeft: c.data?.total_credits !== undefined ? c.data.total_credits - (c.data.total_usage ?? 0) : null, cap: k.data?.limit ?? null, modelKnown: m ? m.some((x) => x.id === model) : null };
}
