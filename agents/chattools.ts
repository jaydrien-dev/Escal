import { readFile } from 'node:fs/promises';
import { CHAT_ARTIFACT_TOOLS } from './artifact-tools.ts';
import { CHAT_MARKETING_TOOLS } from './marketing-tools.ts';
import { CHAT_PLAN_TOOLS } from './plan-tools.ts';
import { CHAT_LOCAL_TOOLS } from './local-tools.ts';
import { CHAT_ACCOUNTING_TOOLS } from './accounting-tools.ts';
import { CHAT_COMPLIANCE_TOOLS } from './compliance-tools.ts';
import { join } from 'node:path';
import type { Actor } from '../accounts/accounts.ts';
import { sourceOf, type Storage } from '../extraction/extract.ts';
import type { ToolSpec } from './llm.ts';
import { retrieve } from './retrieval.ts';
import { findSlots, openActions } from './secretary.ts';

// The tools a helper may use while it answers in a chat (founder, 11 Nov 2026). All of them only read. Each result carries the [ref] it can be cited by,
// and the calculator keeps what it worked out, so a figure in the answer can be traced to a record or to a calculation shown in the chat.

export interface ToolCtx { a: Actor; st?: Storage; threadId?: string | null; agent?: string; seen: Set<string>; calcs: string[]; /** starts a helper's job from this chat at once (not on the next background pass) and posts its result here */ start?: (agent: string, goal: string, threadId: string, context?: string) => Promise<void> }
export interface ChatTool { spec: ToolSpec; run(args: Record<string, unknown>, c: ToolCtx): Promise<string> }
const str = (v: unknown, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// --- a calculator that cannot run code ------------------------------------------------------------------------------------------------------------------
// Numbers, + - * / ^, brackets, a percent sign (12% is 0.12), and round, min, max, sum, abs, sqrt. Nothing else is read, and nothing is evaluated as code.
export function calculate(expression: string): number {
  const src = expression.replace(/,(?=\d{3}\b)/g, '').replace(/[×]/g, '*').replace(/(?<=[\d)])\s*x\s*(?=[\d(.])/gi, '*').replace(/÷/g, '/').replace(/\s+/g, '');
  if (!src || src.length > 200 || !/^[0-9a-z+\-*/^().%,_]+$/i.test(src)) throw new Error('Only numbers, + - * / ^, brackets and % can be calculated.');
  let i = 0;
  const peek = () => src[i];
  const fail = (m = 'That is not an expression I can calculate.') => { throw new Error(m); };
  function primary(): number {
    if (peek() === '(') { i++; const v = expr(); if (src[i++] !== ')') fail('A bracket is not closed.'); return v; }
    const num = src.slice(i).match(/^(\d+\.?\d*|\.\d+)/);
    if (num) { i += num[0].length; return Number(num[0]); }
    const fn = src.slice(i).match(/^([a-z]+)\(/i);
    if (fn) {
      const name = fn[1].toLowerCase(); i += fn[0].length;
      const args: number[] = [];
      if (peek() !== ')') { do { args.push(expr()); } while (src[i] === ',' && ++i); }
      if (src[i++] !== ')') fail('A bracket is not closed.');
      if (name === 'round') return Number(args[0].toFixed(Math.min(Math.max(args[1] ?? 0, 0), 10)));
      if (name === 'min' && args.length) return Math.min(...args);
      if (name === 'max' && args.length) return Math.max(...args);
      if (name === 'sum') return args.reduce((n, x) => n + x, 0);
      if (name === 'abs' && args.length === 1) return Math.abs(args[0]);
      if (name === 'sqrt' && args.length === 1 && args[0] >= 0) return Math.sqrt(args[0]);
      return fail(`I cannot calculate "${name}".`);
    }
    return fail();
  }
  function postfix(): number { let v = primary(); while (peek() === '%') { i++; v /= 100; } return v; }
  function unary(): number { if (peek() === '-') { i++; return -unary(); } if (peek() === '+') { i++; return unary(); } return postfix(); }
  function power(): number { const b = unary(); if (peek() === '^') { i++; return b ** power(); } return b; }
  function term(): number { let v = power(); for (;;) { if (peek() === '*') { i++; v *= power(); } else if (peek() === '/') { i++; const d = power(); if (d === 0) fail('That divides by zero.'); v /= d; } else return v; } }
  function expr(): number { let v = term(); for (;;) { if (peek() === '+') { i++; v += term(); } else if (peek() === '-') { i++; v -= term(); } else return v; } }
  const v = expr();
  if (i < src.length || !Number.isFinite(v)) fail();
  return v;
}
const fmt = (n: number) => String(Number(n.toFixed(6)));

// --- the tools ----------------------------------------------------------------------------------------------------------------------------------------------
const searchRecords: ChatTool = {
  spec: { name: 'search_records', description: 'Search everything the business has: facts, notes, prices and the text of stored documents. Returns the best matches, each with a [ref] to cite. Use specific words (an item code, a name, a term).', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  async run(args, c) {
    const hits = await retrieve(c.a, c.st, str(args.query), { records: 10, passages: 6, prices: 8, scope: c.threadId ?? undefined });
    for (const h of hits) c.seen.add(h.ref);
    return hits.map((h) => `[${h.ref}] ${h.text}`).join('\n') || 'Nothing on record matches.';
  },
};
const readDoc: ChatTool = {
  spec: { name: 'read_document', description: 'Read a stored document by its id (the part after source_document: in a ref).', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  async run(args, c) {
    const id = str(args.id, 60).replace(/^source_document:/, '').split('#')[0];
    const [doc] = UUID.test(id) ? await c.a.dal.find<{ type: string; file_path: string }>('source_documents', { id }) : [];
    if (!doc || !c.st) throw new Error('No document with that id.');
    c.seen.add(`source_document:${id}`);
    return (sourceOf(doc, await readFile(join(c.st.root, doc.file_path))).text ?? '(this kind of file has no text to read)').slice(0, 6000);
  },
};
const clientHistory: ChatTool = {
  spec: { name: 'client_history', description: 'Everything on record about one client: stage and the changes of stage, quotes with totals, payment marks, meeting action items. Leave the name empty in a client session to mean that client.', parameters: { type: 'object', properties: { name: { type: 'string' } } } },
  async run(args, c) {
    let client: { id: string; name: string; stage: string | null; email: string | null } | undefined;
    const clients = await c.a.dal.find<{ id: string; name: string; stage: string | null; email: string | null }>('counterparties', { type: 'client' });
    const name = str(args.name, 120).toLowerCase();
    if (name) client = clients.find((x) => x.name.toLowerCase() === name) ?? clients.find((x) => x.name.toLowerCase().includes(name));
    else if (c.threadId) { const [th] = await c.a.dal.find<{ client_id: string | null }>('chat_threads', { id: c.threadId }); client = clients.find((x) => x.id === th?.client_id); }
    if (!client) return name ? `No client called "${name}" is on record.` : 'This chat is not about one client; give a name.';
    c.seen.add(`counterparty:${client.id}`);
    const out = [`[counterparty:${client.id}] ${client.name}${client.email ? ` (${client.email})` : ''}, stage "${client.stage ?? 'not set'}"`];
    for (const e of (await c.a.dal.find<{ action: string; entity: string; at: Date | string; before: { stage?: string } | null; after: { stage?: string } | null }>('audit_log', { action: 'client.stage_changed', entity: `counterparty:${client.id}` })).slice(-6)) out.push(`Stage change on ${new Date(e.at).toISOString().slice(0, 10)}: ${e.before?.stage ?? '?'} to ${e.after?.stage ?? '?'}`);
    for (const q of await c.a.dal.find<{ id: string; items: { item: string; quantity: number; sell: number; currency: string }[]; status: string }>('quotes', { client_id: client.id })) { c.seen.add(`quote:${q.id}`); out.push(`[quote:${q.id}] (${q.status}) ${q.items.map((l) => `${l.quantity} x ${l.item} at ${l.sell} ${l.currency}`).join('; ')}`); }
    for (const p of await c.a.dal.find<{ id: string; status: string; amount: string | number | null; currency: string | null }>('client_payments', { counterparty_id: client.id })) out.push(`[payment:${p.id}] ${p.status}${p.amount !== null ? ` ${p.amount} ${p.currency ?? ''}` : ''}`);
    return out.join('\n');
  },
};
const listQuotes: ChatTool = {
  spec: { name: 'list_quotes', description: 'List quotes with client, status and total. Optionally only one status (draft, approved, rejected).', parameters: { type: 'object', properties: { status: { type: 'string' } } } },
  async run(args, c) {
    const names = new Map((await c.a.dal.find<{ id: string; name: string }>('counterparties')).map((x) => [x.id, x.name]));
    const rows = (await c.a.dal.find<{ id: string; client_id: string; items: { item: string; quantity: number; sell: number; currency: string }[]; status: string }>('quotes')).filter((q) => !str(args.status) || q.status === str(args.status)).slice(-20);
    for (const q of rows) c.seen.add(`quote:${q.id}`);
    return rows.map((q) => `[quote:${q.id}] ${names.get(q.client_id) ?? 'a client'} (${q.status}): total ${Math.round(q.items.reduce((n, l) => n + l.sell * l.quantity, 0) * 100) / 100} ${q.items[0]?.currency ?? ''}`).join('\n') || 'No quotes.';
  },
};
const actions: ChatTool = {
  spec: { name: 'open_actions', description: 'The open action items from meetings, with owner, due date and the transcript lines each came from.', parameters: { type: 'object', properties: {} } },
  async run(_args, c) {
    const rows = await openActions(c.a);
    for (const r of rows) c.seen.add(`meeting_action:${r.id}`);
    return rows.map((r) => `[meeting_action:${r.id}] ${r.task} · owner: ${r.owner_said ?? 'nobody named'}${r.owner_profile_id ? '' : ' (no person yet)'} · due: ${r.due_on ? String(r.due_on instanceof Date ? r.due_on.toISOString() : r.due_on).slice(0, 10) : (r.due_said ?? 'no date said')} (${r.source_lines})`).join('\n') || 'No open action items.';
  },
};
const slots: ChatTool = {
  spec: { name: 'find_free_slots', description: 'Free stretches of a given length in working hours on the connected calendars. Proposals only; nothing is booked. Other people\'s calendars are not visible.', parameters: { type: 'object', properties: { minutes: { type: 'number' }, days: { type: 'number' }, from: { type: 'string', description: 'YYYY-MM-DD' } }, required: ['minutes'] } },
  async run(args, c) {
    const from = /^\d{4}-\d\d-\d\d$/.test(str(args.from, 12)) ? new Date(`${str(args.from, 12)}T00:00:00Z`) : undefined;
    const r = await findSlots(c.a, { minutes: Number(args.minutes) || 30, days: Number(args.days) || 7, ...(from && !Number.isNaN(from.getTime()) ? { from } : {}) });
    for (const e of r.considered) c.seen.add(e.ref);
    return `${r.slots.map((s) => s.label).join('\n') || 'No free stretch of that length.'}\nBased on ${r.considered.length} event(s) on the connected calendars; other people's calendars are not visible.`;
  },
};
const calc: ChatTool = {
  spec: { name: 'calculate', description: 'Calculate. Use this for ANY arithmetic: totals, margins, percentages, conversions. Numbers, + - * / ^, brackets, % (12% is 0.12), round(x,n), min, max, sum. Example: 500*11.2 or (4.7-4)/4*100.', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } },
  async run(args, c) { const e = str(args.expression, 200), v = calculate(e); const line = `${e} = ${fmt(v)}`; c.calcs.push(line); return line; },
};
export const CHAT_TOOLS: ChatTool[] = [searchRecords, readDoc, clientHistory, listQuotes, actions, slots, calc, ...CHAT_ARTIFACT_TOOLS, ...CHAT_MARKETING_TOOLS, ...CHAT_PLAN_TOOLS, ...CHAT_LOCAL_TOOLS, ...CHAT_ACCOUNTING_TOOLS, ...CHAT_COMPLIANCE_TOOLS];
