import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { listCurrent } from '../memory/memory.ts';
import { raiseAlert } from './loops.ts';
import { privacyOn } from '../memory/privacy.ts';

// The filing system, kept by the Admin helper (founder, 13 Nov 2026): EVERYTHING the business makes or keeps has one unique code and one place, whatever kind of
// business it is: quotes, messages, orders, documents, memory, jobs. A code is given once and never changes or repeats; it is not edited, reused or deleted. The
// places form one tree (Clients, Suppliers, Documents, Memory, Marketing) that can be shown as a diagram and exported as a file the business can keep.
// Plain code, no model. The Admin helper only files: it never sends, approves or changes the thing it files.
export const KINDS: Record<string, { prefix: string; label: string; one: string }> = {
  quote: { prefix: 'QUO', label: 'Quotes', one: 'Quote' },
  confirmation: { prefix: 'CNF', label: 'Order confirmations', one: 'Order confirmation' },
  reminder: { prefix: 'REM', label: 'Payment reminders', one: 'Payment reminder' },
  payment_request: { prefix: 'PAY', label: 'Invoices', one: 'Invoice' }, // the code stays PAY-: a code is never changed once given
  update: { prefix: 'UPD', label: 'Status updates', one: 'Status update' },
  followup: { prefix: 'FUP', label: 'Follow-ups', one: 'Follow-up' },
  reply: { prefix: 'RPL', label: 'Replies', one: 'Reply' },
  meeting: { prefix: 'MTG', label: 'Meeting follow-ups', one: 'Meeting follow-up' },
  checkin: { prefix: 'CHK', label: 'Check-ins', one: 'Check-in' },
  renewal: { prefix: 'RNW', label: 'Renewal notes', one: 'Renewal note' },
  supplier_chase: { prefix: 'CHS', label: 'Supplier reminders', one: 'Supplier reminder' },
  supplier_order: { prefix: 'PO', label: 'Supplier orders', one: 'Supplier order' },
  rfq: { prefix: 'RFQ', label: 'Price requests', one: 'Price request' },
  price: { prefix: 'PRC', label: 'Prices', one: 'Price' },
  document: { prefix: 'DOC', label: 'Documents', one: 'Document' },
  memory: { prefix: 'MEM', label: 'Memory', one: 'Memory item' },
  brief: { prefix: 'BRF', label: 'Marketing briefs', one: 'Marketing brief' },
  content: { prefix: 'CNT', label: 'Marketing content', one: 'Marketing content' },
  artifact: { prefix: 'ART', label: 'Artifacts', one: 'Artifact' },
  job: { prefix: 'J', label: 'Jobs', one: 'Job' }, // a job keeps the reference it was opened with (chat/jobs.ts)
};
export interface Filed { id: string; kind: string; year: number; seq: number; code: string; ref: string; title: string; folder: string; filed_by: string; created_at: Date | string }
const CLIENT_KINDS = new Set(['quote', 'confirmation', 'reminder', 'payment_request', 'update', 'followup', 'reply', 'meeting', 'checkin', 'renewal', 'job']);
const clean = (s: string) => s.replace(/[/\\]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Unnamed';
export const codeOf = (kind: string, year: number, seq: number) => (kind === 'job' ? `J-${String(seq).padStart(4, '0')}` : `${KINDS[kind].prefix}-${year}-${String(seq).padStart(4, '0')}`);

// Files one thing and returns its code. Filing the same thing again returns the code it already has. Things filed at the same moment in one business wait their turn
// (the unique constraint still protects against another process), so numbers come out in order with no gaps from collisions.
const queue = new Map<string, Promise<unknown>>();
export function fileOutput(a: Actor, o: Parameters<typeof fileOne>[1]): Promise<string> {
  const next = (queue.get(a.dal.tenantId) ?? Promise.resolve()).catch(() => undefined).then(() => fileOne(a, o));
  queue.set(a.dal.tenantId, next);
  return next;
}
async function fileOne(a: Actor, o: { kind: string; ref: string; title: string; folder: string; code?: { year: number; seq: number } }): Promise<string> {
  if (!KINDS[o.kind]) throw new Error(`nothing to file under "${o.kind}"`);
  const have = () => a.dal.find<Filed>('filing_codes', { ref: o.ref }).then((r) => r[0]);
  const again = await have();
  if (again) return again.code;
  const year = o.code?.year ?? new Date().getUTCFullYear();
  let last: unknown;
  for (let tries = 0; tries < 6; tries++) {
    const seq = o.code?.seq ?? (await a.dal.find<Filed>('filing_codes', { kind: o.kind, year })).reduce((m, x) => Math.max(m, x.seq), 0) + 1;
    const code = codeOf(o.kind, year, seq), id = randomUUID();
    try {
      await a.dal.insert('filing_codes', { id, kind: o.kind, year, seq, code, ref: o.ref, title: o.title.slice(0, 160), folder: o.folder, filed_by: 'agent:admin' });
    } catch (e) { last = e; const now = await have(); if (now) return now.code; continue; } // two things filed at once chose the same number: take the next
    await appendAudit(a.dal, { actor: 'agent:admin', action: 'filing.assigned', entity: `filing:${id}`, source: o.ref, after: { code, folder: o.folder } });
    return code;
  }
  throw last instanceof Error ? last : new Error('could not file this');
}

// The folder a thing is kept in. Things about a client are kept under that client, things about a supplier under that supplier.
export const folderFor = (kind: string, who: { client?: string; supplier?: string; extra?: string }) =>
  CLIENT_KINDS.has(kind) ? `Clients/${clean(who.client ?? 'Unknown client')}/${KINDS[kind].label}`
  : kind === 'supplier_order' || kind === 'rfq' || kind === 'supplier_chase' || kind === 'price' ? `Suppliers/${clean(who.supplier ?? 'Several suppliers')}/${KINDS[kind].label}`
  : kind === 'document' ? `Documents/${clean(who.extra ?? 'Other')}`
  : kind === 'memory' ? `Memory/${clean(who.extra ?? 'General')}`
  : kind === 'artifact' ? 'Artifacts'
  : `Marketing/${KINDS[kind].label}`;

// Files whatever has no code yet. Run when the filing page opens and in the background, so a code is there before anyone looks for it. Memory items are
// filed only when `memory` is set (the background run); what a person may see of them is decided again when the page is drawn.
export async function fileNew(a: Actor): Promise<number> {
  const done = new Set((await a.dal.find<Filed>('filing_codes')).map((x) => x.ref));
  const names = new Map((await a.dal.find<{ id: string; name: string }>('counterparties')).map((c) => [c.id, c.name]));
  let n = 0;
  const file = async (kind: string, ref: string, title: string, who: Parameters<typeof folderFor>[1], code?: { year: number; seq: number }) => {
    if (done.has(ref)) return;
    try { await fileOutput(a, { kind, ref, title, folder: folderFor(kind, who), code }); done.add(ref); n++; } catch { /* left for the next run */ }
  };
  const byTime = <T extends { created_at?: Date | string; received_at?: Date | string; opened_at?: Date | string }>(xs: T[]) => [...xs].sort((x, y) => +new Date(x.created_at ?? x.received_at ?? x.opened_at ?? 0) - +new Date(y.created_at ?? y.received_at ?? y.opened_at ?? 0));
  for (const q of await a.dal.find<{ id: string; client_id: string }>('quotes')) await file('quote', `quote:${q.id}`, `Quote for ${names.get(q.client_id) ?? 'a client'}`, { client: names.get(q.client_id) });
  for (const o of byTime(await a.dal.find<{ id: string; kind: string; content: { client_id?: string; kind?: string; supplier_ids?: string[] } | null; created_at: Date | string }>('agent_outputs'))) {
    const c = o.content ?? {};
    if (o.kind === 'message_draft' && c.kind && c.kind !== 'supplier_order' && KINDS[c.kind]) {
      const supplier = c.kind === 'rfq' || c.kind === 'supplier_chase' ? (c.supplier_ids?.length === 1 ? names.get(c.supplier_ids[0]) : undefined) : undefined;
      await file(c.kind, `message:${o.id}`, `${KINDS[c.kind].one}${c.client_id ? ` for ${names.get(c.client_id) ?? 'a client'}` : ''}`, { client: c.client_id ? names.get(c.client_id) : undefined, supplier });
    } else if (o.kind === 'post_draft') await file('content', `agent_output:${o.id}`, `Post for ${(c as { channel?: string }).channel ?? 'a channel'}`, {});
    else if (o.kind === 'campaign_brief') await file('brief', `agent_output:${o.id}`, 'Marketing brief', {});
    else if (o.kind === 'content_draft') await file('content', `agent_output:${o.id}`, 'Marketing content', {});
  }
  for (const s of await a.dal.find<{ id: string; supplier_id: string; client_id: string; created_at: Date | string }>('supplier_orders')) await file('supplier_order', `supplier_order:${s.id}`, `Order to ${names.get(s.supplier_id) ?? 'a supplier'} for ${names.get(s.client_id) ?? 'a client'}`, { supplier: names.get(s.supplier_id) });
  for (const p of await a.dal.find<{ id: string; counterparty_id: string; item: string; value: string | number; currency: string }>('prices')) await file('price', `price:${p.id}`, `${p.item} from ${names.get(p.counterparty_id) ?? 'a supplier'}: ${p.value} ${p.currency}`, { supplier: names.get(p.counterparty_id) });
  for (const d of byTime(await a.dal.find<{ id: string; type: string; filename: string | null; received_at: Date | string }>('source_documents'))) await file('document', `source_document:${d.id}`, d.filename ?? `${d.type} file`, { extra: d.type });
  for (const j of byTime(await a.dal.find<{ id: string; reference: string; title: string; counterparty_id: string; opened_at: Date | string }>('jobs'))) {
    const m = j.reference.match(/^J-(\d+)$/);
    if (m) await file('job', `job:${j.id}`, j.title || j.reference, { client: names.get(j.counterparty_id) }, { year: new Date(j.opened_at).getUTCFullYear(), seq: Number(m[1]) });
  }
  for (const x of byTime(await a.dal.find<{ id: string; title: string; created_at: Date | string }>('artifacts'))) await file('artifact', `artifact:${x.id}`, x.title, {});
  for (const i of await listCurrent(a, { type: 'fact' })) await file('memory', `memory_item:${i.id}`, `${i.entity_key ?? ''} ${i.field ?? ''}`.trim() || 'Memory item', { extra: i.entity_key ?? 'General' });
  return n;
}

// --- What the page and the export show --------------------------------------------------------------------------------------------------------------------
export interface Node { name: string; entries: Filed[]; children: Node[] }
export interface FilingView { entries: Filed[]; tree: Node; total: number; q: string }

// What this person may see: memory items follow the privacy rules (listItems), and uploaded documents and prices (what suppliers charge) are for admins.
export async function filingView(a: Actor, q = ''): Promise<FilingView> {
  await fileNew(a);
  const all = await a.dal.find<Filed>('filing_codes');
  const seeMemory = new Set((await listCurrent(a, { type: 'fact' })).map((i) => `memory_item:${i.id}`));
  const shown = all.filter((e) => (e.kind !== 'memory' || seeMemory.has(e.ref)) && ((e.kind !== 'document' && e.kind !== 'price') || a.role === 'admin' || !privacyOn()));
  const needle = q.trim().toLowerCase();
  const entries = shown.filter((e) => !needle || e.code.toLowerCase().includes(needle) || e.title.toLowerCase().includes(needle) || e.folder.toLowerCase().includes(needle))
    .sort((x, y) => x.folder.localeCompare(y.folder) || x.year - y.year || x.seq - y.seq);
  return { entries, tree: treeOf(entries), total: shown.length, q };
}
function treeOf(entries: Filed[]): Node {
  const root: Node = { name: 'Business', entries: [], children: [] };
  for (const e of entries) {
    let at = root;
    for (const part of e.folder.split('/')) { let next = at.children.find((c) => c.name === part); if (!next) { next = { name: part, entries: [], children: [] }; at.children.push(next); } at = next; }
    at.entries.push(e);
  }
  return root;
}

// The month's pack (founder, 14 Nov 2026): what was filed in one month, by kind, with every code and where it is kept, as a page and a spreadsheet to hand to whoever does the books.
// It is the filing index cut by month (what this person may see, nothing more); it adds up nothing and decides nothing. "Filed in" is the day the Admin helper gave the code,
// which is within minutes of the thing being made.
export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const previousMonth = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
export interface MonthView extends FilingView { month: string; byKind: { kind: string; label: string; n: number }[] }
export async function monthView(a: Actor, month: string): Promise<MonthView> {
  if (!MONTH.test(month)) throw new Error('Choose a month like 2026-10.');
  const v = await filingView(a);
  const entries = v.entries.filter((e) => new Date(e.created_at).toISOString().slice(0, 7) === month);
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1);
  return { entries, tree: treeOf(entries), total: entries.length, q: '', month, byKind: [...counts].map(([kind, n]) => ({ kind, label: KINDS[kind]?.label ?? kind, n })).sort((x, y) => y.n - x.n || x.label.localeCompare(y.label)) };
}

// In the first days of a month the Admin helper tells the team last month's pack is ready (once). Only things everyone may see are counted: no document, price or memory.
const PERSONAL = new Set(['document', 'price', 'memory']);
export async function monthPackAlert(dal: import('../tenancy/dal.ts').TenantDal, now = new Date()): Promise<boolean> {
  if (now.getUTCDate() > 10) return false;
  const month = previousMonth(now);
  const mine = (await dal.find<Filed>('filing_codes')).filter((e) => !PERSONAL.has(e.kind) && new Date(e.created_at).toISOString().slice(0, 7) === month);
  if (!mine.length) return false;
  const name = new Date(`${month}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return !!await raiseAlert(dal, { id: 'month_pack', agent: 'admin' }, {
    key: `month_pack:${month}`, source: `filing:${mine[0].id}`, lane: 'notes', link: `/filing/month?m=${month}`,
    summary: `The pack for ${name} is ready: ${mine.length} things were filed`,
    reason: 'It lists every quote, message and order of the month with its code and where it is kept, as a spreadsheet for whoever does your books. Nothing is sent.',
  });
}
const lastPack = new Map<string, number>();
export async function monthPackOften(dal: import('../tenancy/dal.ts').TenantDal, now = new Date()): Promise<boolean> {
  if (now.getTime() - (lastPack.get(dal.tenantId) ?? 0) < 6 * 3_600_000) return false;
  lastPack.set(dal.tenantId, now.getTime());
  return monthPackAlert(dal, now);
}

const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
// A plain index the business can open in any spreadsheet; the codes, what each is, and where it is kept.
export const filingCsv = (v: FilingView) => `﻿Code,What it is,Kind,Folder,Filed on\n${v.entries.map((e) => [e.code, e.title, KINDS[e.kind]?.one ?? e.kind, e.folder, new Date(e.created_at).toISOString().slice(0, 10)].map(cell).join(',')).join('\n')}\n`;
export const filingJson = (v: FilingView) => JSON.stringify({ generated_at: new Date().toISOString(), note: 'Every code is unique and never reused. A folder path is Business/<folder>.', codes: v.entries.map((e) => ({ code: e.code, title: e.title, kind: e.kind, folder: e.folder, ref: e.ref, filed_on: new Date(e.created_at).toISOString() })) }, null, 2);

// The background run: the Admin helper files what is new, at most every ten minutes per business. It acts as a system admin only so that nothing is skipped; what a
// person may SEE of it is decided again when the page is drawn (filingView).
const lastRun = new Map<string, number>();
export async function fileNewOften(dal: import('../tenancy/dal.ts').TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < 600_000) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return fileNew({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'admin', mfaEnabled: false, mfaVerified: false, sessionId: '' } as Actor);
}
