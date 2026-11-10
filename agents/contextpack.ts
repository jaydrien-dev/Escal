import type { Actor } from '../accounts/accounts.ts';
import { UTC_OFFSET_HOURS } from '../config/asks.ts';
import type { Storage } from '../extraction/extract.ts';
import { broughtInBy } from '../chat/clients.ts';
import { estimateTokens } from './context.ts';
import { retrieve } from './retrieval.ts';
import { events, localDay, localTime, openActions } from './secretary.ts';

// The context pack: what a helper is given for one request, assembled and ranked, inside a token budget, every line with the [ref] it can be cited by
// (founder, 11 Nov 2026). In a client's session it opens with who the client is and the history that matters (stage, quotes, payments, open jobs and
// action items, the latest meeting minutes); then, for any chat, the records, prices and document passages that best match the request. A pack never
// says more than the records do, and says plainly when nothing matched.

export interface Pack { text: string; refs: string[]; tokens: number }
const BUDGET = 7000; // tokens for the whole pack (the chat's own history has the rest of the window)

const money = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-GB', { maximumFractionDigits: 2 });

async function clientSection(a: Actor, threadId: string): Promise<string[]> {
  const [th] = await a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId });
  if (!th?.client_id) return [];
  const [c] = await a.dal.find<{ id: string; name: string; stage: string | null; email: string | null }>('counterparties', { id: th.client_id });
  if (!c) return [];
  const out = [`Client: ${c.name}${c.email ? `, contact ${c.email}` : ''}, at the stage "${c.stage ?? 'not set'}" [counterparty:${c.id}]. Brought in by ${(await broughtInBy(a, c.id)) ?? 'an email from the client'}.`];
  const quotes = (await a.dal.find<{ id: string; items: { item: string; quantity: number; sell: number; currency: string }[]; status: string }>('quotes', { client_id: c.id })).slice(-5);
  for (const q of quotes) out.push(`Quote [quote:${q.id}] (${q.status}): ${q.items.map((l) => `${l.quantity} x ${l.item} at ${l.sell} ${l.currency}`).join('; ')}; total ${money(q.items.reduce((n, l) => n + l.sell * l.quantity, 0))} ${q.items[0]?.currency ?? ''}`);
  for (const p of (await a.dal.find<{ id: string; status: string; amount: string | number | null; currency: string | null; note: string | null }>('client_payments', { counterparty_id: c.id })).slice(-3)) out.push(`Payment mark [payment:${p.id}]: ${p.status}${p.amount !== null ? `, ${p.amount} ${p.currency ?? ''}` : ''} (the team's word, not a bank record)`);
  const jobs = (await a.dal.find<{ id: string; title: string; status: string }>('session_jobs', { thread_id: threadId })).filter((j) => j.status === 'open');
  if (jobs.length) out.push(`Open small jobs: ${jobs.map((j) => j.title).join('; ')}`);
  const acts = (await openActions(a)).filter((x) => x.thread_id === threadId);
  if (acts.length) out.push(`Open action items from meetings: ${acts.map((x) => `${x.task}${x.due_on ? ` (due ${String(x.due_on instanceof Date ? x.due_on.toISOString() : x.due_on).slice(0, 10)})` : ''} [meeting_action:${x.id}]`).join('; ')}`);
  const minutes = (await a.dal.find<{ seq: number | string; content: string }>('chat_messages', { thread_id: threadId })).filter((m) => m.content.startsWith('Minutes of')).sort((x, y) => Number(y.seq) - Number(x.seq))[0];
  if (minutes) out.push(`Latest meeting minutes: ${minutes.content.split('\n\n').slice(0, 2).join(' ').slice(0, 900)}`);
  return out;
}

export async function buildPack(a: Actor, st: Storage | undefined, o: { agent: string; text: string; threadId?: string | null; budget?: number; now?: Date }): Promise<Pack> {
  const budget = o.budget ?? BUDGET, lines: string[] = [], refs: string[] = [];
  let used = 0;
  const add = (title: string, rows: string[]) => {
    const kept: string[] = [];
    for (const r of rows) { const n = estimateTokens(r) + 2; if (used + n > budget) break; used += n; kept.push(r); for (const m of r.matchAll(/\[((?:memory_item|price|quote|payment|source_document|meeting_action|counterparty|calendar):[^\]]+)\]/g)) refs.push(m[1]); }
    if (kept.length) lines.push(`${title}\n${kept.map((r) => `- ${r}`).join('\n')}`);
  };
  if (o.threadId) add('This client', await clientSection(a, o.threadId));
  const hits = await retrieve(a, st, o.text, { scope: o.threadId ?? undefined });
  const records = hits.filter((h) => h.kind !== 'passage');
  const withRef = (h: { ref: string; text: string }) => `${h.text} [${h.ref}]`;
  add('Records and prices that match the request', records.map(withRef));
  for (const h of hits) if (h.kind !== 'passage') refs.push(h.ref);
  const passages = hits.filter((h) => h.kind === 'passage');
  add('Passages of stored documents that match the request', passages.map(withRef));
  for (const h of passages) refs.push(h.ref);
  if (o.agent === 'secretary' || /\b(meeting|call|schedule|free|today|tomorrow|week|calendar|appointment)\b/i.test(o.text)) {
    const now = o.now ?? new Date();
    const evs = (await events(a, now, new Date(now.getTime() + 7 * 86_400_000))).slice(0, 8);
    add('On the connected calendars in the next seven days', evs.map((e) => `${localDay(e.start)} ${e.allDay ? 'all day' : `${localTime(e.start)}-${localTime(e.end)}`} ${e.title} [${e.ref}] (times are UTC${UTC_OFFSET_HOURS >= 0 ? '+' : ''}${UTC_OFFSET_HOURS})`));
  }
  const text = lines.length ? lines.join('\n\n') : 'Nothing on record matched this request.';
  return { text, refs: [...new Set(refs)], tokens: used };
}
