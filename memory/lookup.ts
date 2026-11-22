import type { Actor } from '../accounts/accounts.ts';
import { filingView, KINDS } from '../agents/filing.ts';
import { listCurrent } from './memory.ts';
import { privacyOn } from './privacy.ts';

// One way to look things up in everything the business keeps (founder, 16 Nov 2026): the Memory page's search box and the helpers' search_filing tool both use it. It only READS, and only
// what this person may already see (the same rules as the Filing page). It picks a display for each kind of thing it finds: a table for prices and quotes, a card for a client or supplier, a
// list for facts and documents, numbers for an overview. The words are matched plainly; an AI may turn a question into a filter first (`interpret`), but it never writes an answer: every row
// here comes from a record and carries its reference.
export const SOURCES = ['client', 'supplier', 'price', 'quote', 'memory', 'filed'] as const;
export type Source = (typeof SOURCES)[number];
export interface Query { text: string; kinds?: Source[]; client?: string; item?: string; from?: string; to?: string }
export type Cell = string | { text: string; href: string };
export type Block =
  | { type: 'numbers'; title: string; items: { label: string; value: number; href: string }[] }
  | { type: 'table'; title: string; columns: string[]; rows: Cell[][] }
  | { type: 'card'; title: string; href?: string; facts: [string, string][]; links: { text: string; href: string }[] }
  | { type: 'list'; title: string; rows: { code?: string; text: string; meta: string; href?: string; itemId?: string }[] };
export interface Hit { ref: string; text: string }
export interface Answer { query: Query; blocks: Block[]; hits: Hit[]; empty: boolean }

const LIMIT = 40;
const norm = (s: unknown) => String(s ?? '').toLowerCase();
const words = (s: string) => norm(s).split(/\s+/).filter(Boolean);
const matches = (hay: string, ws: string[]) => ws.every((w) => norm(hay).includes(w));
const day = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : '');
const money = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const within = (v: unknown, q: Query) => { const d = day(v); return !(q.from && d && d < q.from) && !(q.to && d && d > q.to); };

export async function lookup(a: Actor, query: Query): Promise<Answer> {
  const q: Query = { ...query, text: query.text.trim().slice(0, 200) };
  const ws = words(q.text), want = (s: Source) => !q.kinds?.length || q.kinds.includes(s);
  const hasFilter = !!(ws.length || q.client || q.item || q.from || q.to || q.kinds?.length);
  const blocks: Block[] = [], hits: Hit[] = [];
  const people = await a.dal.find<{ id: string; type: string; name: string; email: string | null; stage: string | null }>('counterparties');
  const name = new Map(people.map((p) => [p.id, p.name]));
  const threads = await a.dal.find<{ id: string; client_id: string | null }>('chat_threads');
  const entries = (await filingView(a)).entries, codes = new Map(entries.map((e) => [e.ref, e.code])), filedAt = new Map(entries.map((e) => [e.ref, e.created_at])); // a quote has no date of its own: the day it was filed is its day
  const seePrices = a.role === 'admin' || !privacyOn(); // what suppliers charge is for admins once the privacy layer is on

  if (!hasFilter) { // an overview: how much of each kind there is, each a way in
    const quotes = (await a.dal.find('quotes')).length, prices = seePrices ? (await a.dal.find('prices')).length : 0, facts = (await listCurrent(a, { type: 'fact' })).length;
    const filed = (await filingView(a)).total;
    const item = (label: string, value: number, s: Source) => ({ label, value, href: `/memory?kinds=${s}` });
    return { query: q, empty: false, hits, blocks: [{ type: 'numbers', title: 'lookup.overview', items: [
      item('lookup.n.client', people.filter((p) => p.type === 'client').length, 'client'), item('lookup.n.supplier', people.filter((p) => p.type === 'supplier').length, 'supplier'),
      item('lookup.n.quote', quotes, 'quote'), ...(seePrices ? [item('lookup.n.price', prices, 'price')] : []), item('lookup.n.memory', facts, 'memory'), item('lookup.n.filed', filed, 'filed')] }] };
  }

  // Clients and suppliers: a card each, with where to go next.
  for (const type of ['client', 'supplier'] as const) {
    if (!want(type)) continue;
    const found = people.filter((p) => p.type === type && matches(`${p.name} ${p.email ?? ''}`, ws) && (!q.client || norm(p.name).includes(norm(q.client)))).slice(0, 6);
    for (const p of found) {
      const th = threads.find((x) => x.client_id === p.id);
      const quotesOf = (await a.dal.find<{ client_id: string }>('quotes')).filter((x) => x.client_id === p.id).length;
      blocks.push({ type: 'card', title: p.name, href: th ? `/chat/t/${th.id}` : undefined,
        facts: [['lookup.f.kind', `lookup.n.${type}`], ...(p.stage ? [['lookup.f.stage', p.stage] as [string, string]] : []), ...(p.email ? [['lookup.f.email', p.email] as [string, string]] : []), ...(type === 'client' ? [['lookup.f.quotes', String(quotesOf)] as [string, string]] : [])],
        links: [...(th ? [{ text: 'lookup.open', href: `/chat/t/${th.id}` }] : []), { text: 'lookup.sees', href: `/memory?q=${encodeURIComponent(p.name)}` }] });
      hits.push({ ref: `counterparty:${p.id}`, text: `${type} ${p.name}${p.stage ? `, stage ${p.stage}` : ''}${p.email ? `, ${p.email}` : ''}${th ? ', has a chat session' : ', no chat session yet'}` });
    }
  }
  // Prices: a table.
  if (want('price') && seePrices) {
    const rows = (await a.dal.find<{ id: string; counterparty_id: string; item: string; value: string | number; currency: string; unit: string | null; valid_from: unknown; valid_to: unknown }>('prices'))
      .filter((p) => matches(`${p.item} ${name.get(p.counterparty_id) ?? ''}`, ws) && (!q.item || norm(p.item).includes(norm(q.item))) && (!q.client || norm(name.get(p.counterparty_id)).includes(norm(q.client)))).slice(0, LIMIT);
    if (rows.length) {
      blocks.push({ type: 'table', title: 'lookup.prices', columns: ['lookup.c.item', 'lookup.c.supplier', 'lookup.c.price', 'lookup.c.valid', 'lookup.c.code'],
        rows: rows.map((p) => [p.item, name.get(p.counterparty_id) ?? '', `${money(Number(p.value))} ${p.currency}${p.unit ? ` / ${p.unit}` : ''}`, `${day(p.valid_from) || '…'} → ${day(p.valid_to) || '…'}`, codes.get(`price:${p.id}`) ?? '']) });
      for (const p of rows) hits.push({ ref: `price:${p.id}`, text: `${p.item} from ${name.get(p.counterparty_id) ?? 'a supplier'}: ${p.value} ${p.currency}${p.unit ? ` per ${p.unit}` : ''}, valid ${day(p.valid_from) || 'from the start'} to ${day(p.valid_to) || 'no end date'}` });
    }
  }
  // Quotes: a table with the total of each.
  if (want('quote')) {
    const rows = (await a.dal.find<{ id: string; client_id: string; status: string; items: { item: string; sell: number; quantity: number; currency: string }[]; created_at: unknown }>('quotes'))
      .filter((x) => matches(`${name.get(x.client_id) ?? ''} ${(x.items ?? []).map((i) => i.item).join(' ')} ${x.status}`, ws) && (!q.client || norm(name.get(x.client_id)).includes(norm(q.client)))
        && (!q.item || (x.items ?? []).some((i) => norm(i.item).includes(norm(q.item)))) && within(filedAt.get(`quote:${x.id}`) ?? x.created_at, q)).slice(0, LIMIT);
    if (rows.length) {
      const total = (x: (typeof rows)[number]) => `${money((x.items ?? []).reduce((s, i) => s + i.sell * i.quantity, 0))} ${x.items?.[0]?.currency ?? ''}`.trim();
      blocks.push({ type: 'table', title: 'lookup.quotes', columns: ['lookup.c.code', 'lookup.c.client', 'lookup.c.status', 'lookup.c.total', 'lookup.c.date'],
        rows: rows.map((x) => [codes.get(`quote:${x.id}`) ?? '', name.get(x.client_id) ?? '', x.status, total(x), day(filedAt.get(`quote:${x.id}`) ?? x.created_at)]) });
      for (const x of rows) hits.push({ ref: `quote:${x.id}`, text: `quote ${codes.get(`quote:${x.id}`) ?? ''} for ${name.get(x.client_id) ?? 'a client'}, ${x.status}, total ${total(x)}, ${x.items.map((i) => `${i.quantity} x ${i.item} at ${i.sell}`).join('; ')}` });
    }
  }
  // Facts the business keeps: a list, each with how far it can be trusted.
  if (want('memory')) {
    const rows = (await listCurrent(a, { type: 'fact' })).filter((i) => matches(`${i.entity_key ?? ''} ${i.field ?? ''} ${typeof i.value === 'string' ? i.value : JSON.stringify(i.value)}`, ws) && (!q.item || norm(`${i.entity_key} ${i.field}`).includes(norm(q.item)))).slice(0, LIMIT);
    if (rows.length) {
      blocks.push({ type: 'list', title: 'lookup.facts', rows: rows.map((i) => ({ code: codes.get(`memory_item:${i.id}`), text: `${i.entity_key ?? ''} · ${i.field ?? ''}: ${typeof i.value === 'string' ? i.value : JSON.stringify(i.value)}`, meta: `trust.${i.trust_level}`, itemId: i.id })) });
      for (const i of rows) hits.push({ ref: `memory_item:${i.id}`, text: `${i.entity_key ?? ''} ${i.field ?? ''}: ${typeof i.value === 'string' ? i.value : JSON.stringify(i.value)} (${i.trust_level})` });
    }
  }
  // Everything else that is filed (messages, orders, documents, jobs...): a list with its code and folder.
  if (want('filed')) {
    const rows = (await filingView(a, q.text)).entries.filter((e) => !['quote', 'price', 'memory'].includes(e.kind) && within(e.created_at, q) && (!q.client || norm(`${e.title} ${e.folder}`).includes(norm(q.client)))).slice(0, LIMIT);
    if (rows.length) blocks.push({ type: 'list', title: 'lookup.filed', rows: rows.map((e) => ({ code: e.code, text: e.title, meta: `${KINDS[e.kind]?.one ?? e.kind} · ${e.folder}`, href: `/memory?view=browse&q=${encodeURIComponent(e.code)}` })) });
    for (const e of rows) hits.push({ ref: e.ref, text: `${e.code} ${KINDS[e.kind]?.one ?? e.kind}: ${e.title} (in ${e.folder})` });
  }
  return { query: q, blocks, hits, empty: !blocks.length };
}

/** A question in plain words -> a filter. The model only fills in fields (it never answers); anything it gets wrong is visible, because the page shows the filter it understood. */
export async function interpret(ask: (prompt: string) => Promise<string>, text: string, today = new Date()): Promise<Query | null> {
  const prompt = `Turn a question about a business's records into a search filter. Records are: clients, suppliers, prices, quotes, memory facts, filed items. Today is ${today.toISOString().slice(0, 10)}.\n`
    + 'Reply with JSON only: {"text":"keywords that must appear, or empty","kinds":["client"|"supplier"|"price"|"quote"|"memory"|"filed"],"client":"a client or supplier name, or empty","item":"an item name, or empty","from":"YYYY-MM-DD or empty","to":"YYYY-MM-DD or empty"}. Leave "kinds" empty to look everywhere. Do not answer the question.\n'
    + `Question: ${text.slice(0, 400)}`;
  try {
    const m = (await ask(prompt)).match(/\{[\s\S]*\}/);
    const o = m ? JSON.parse(m[0]) as Record<string, unknown> : null;
    if (!o) return null;
    const s = (v: unknown, n = 120) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    const date = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(s(v, 10)) ? s(v, 10) : undefined);
    const kinds = (Array.isArray(o.kinds) ? o.kinds : []).filter((k): k is Source => (SOURCES as readonly unknown[]).includes(k));
    return { text: s(o.text, 200), ...(kinds.length && { kinds }), ...(s(o.client) && { client: s(o.client) }), ...(s(o.item) && { item: s(o.item) }), ...(date(o.from) && { from: date(o.from) }), ...(date(o.to) && { to: date(o.to) }) };
  } catch { return null; }
}

/** The filter as a plain sentence, so the person sees what was understood. */
export const describe = (q: Query): string => [q.kinds?.length ? q.kinds.join(', ') : '', q.text && `“${q.text}”`, q.client && `client ${q.client}`, q.item && `item ${q.item}`, q.from && `from ${q.from}`, q.to && `to ${q.to}`].filter(Boolean).join(' · ');
