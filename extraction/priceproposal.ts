import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { createApproval, onApproved, type ApprovalRow } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import type { Extraction } from './extract.ts';

// Prices read from a document become a proposal for a person (founder, 11 Nov 2026). Until now the values read from a supplier's mail or price list were
// stored with their sources and went no further: nothing put them in the price book, so a quote could never find a price. Now each document with prices
// gets ONE card in the Inbox ("Add 3 prices from multi-supplier.eml?") listing what it would add, and when a person approves it the prices go in, each
// with the line it came from. Money always needs a person: nothing here approves itself. A price that replaces a still-valid one ends the old one.

export const PRICE_STEP = 'price_book_update';
const PRICE_WORKFLOW = 'Price book agent'; // ends in "agent": it is a helper's own, not a workflow the business built

export interface PriceRow { item: string; value: number; currency: string; unit: string | null; valid_from: string | null; valid_to: string | null; supplier: string; ref: string }

const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const text = (v: unknown, n = 120) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

export function rowsOf(ex: Extraction, documentId: string): PriceRow[] {
  const out: PriceRow[] = [];
  for (const r of ex.records) {
    const f = r.fields, item = text(f.item?.value), cur = text(f.currency?.value, 3).toUpperCase(), value = Number(f.value?.value);
    if (!item || !/^[A-Z]{3}$/.test(cur) || !Number.isFinite(value) || value <= 0) continue;
    // "per unit" is stored as "unit": the display adds the "per"
    const loc = String((f.value?.source as { location?: string } | undefined)?.location ?? '').replace(/\s+/g, '-');
    out.push({ item, value, currency: cur, unit: text(f.unit?.value, 40).replace(/^per\s+/i, '') || null, valid_from: day(f.valid_from?.value), valid_to: day(f.valid_to?.value), supplier: text(f.counterparty?.value) || 'Unnamed supplier', ref: `source_document:${documentId}${loc ? `#${loc}` : ''}` });
  }
  return out;
}

async function workflowId(dal: TenantDal): Promise<string> {
  const [w] = await dal.find<{ id: string }>('workflows', { name: PRICE_WORKFLOW });
  if (w) return w.id;
  const id = randomUUID();
  await dal.insert('workflows', { id, name: PRICE_WORKFLOW });
  return id;
}

// One card for a set of price rows read from a document (a mail, a price list, or a pasted spreadsheet). Nothing is written to the price book until it is approved.
export async function createPriceCard(dal: TenantDal, d: { id: string; filename: string | null }, rows: PriceRow[], model: string, promptVersion: string): Promise<string> {
    const today = new Date().toISOString().slice(0, 10);
    const suppliers = await dal.find<{ id: string; name: string }>('counterparties', { type: 'supplier' });
    const same = (r: PriceRow) => suppliers.find((s) => s.name.toLowerCase() === r.supplier.toLowerCase());
    const replaces = (await dal.find<{ counterparty_id: string; item: string; valid_from: Date | string | null; valid_to: Date | string | null }>('prices'))
      .filter((p) => rows.some((r) => same(r)?.id === p.counterparty_id && r.item.toLowerCase() === p.item.toLowerCase()) && (!p.valid_to || String(p.valid_to instanceof Date ? p.valid_to.toISOString() : p.valid_to).slice(0, 10) >= today)).length;
    const newSuppliers = [...new Set(rows.filter((r) => !same(r)).map((r) => r.supplier))];
    const after: Record<string, string> = {};
    for (const r of rows) after[`${r.supplier}: ${r.item}`] = `${r.value} ${r.currency}${r.unit ? ` per ${r.unit}` : ''}${r.valid_from ? ` from ${r.valid_from}` : ''}${r.valid_to ? ` until ${r.valid_to}` : ''}`;
  const id = await createApproval(dal, {
      workflowId: await workflowId(dal), step: PRICE_STEP, stepType: 'update_record', createdBy: 'agent:admin', modelVersion: model, promptVersion,
      proposal: {
        change: `Add ${rows.length} price${rows.length > 1 ? 's' : ''} from "${d.filename ?? 'a document'}" to the price book?${replaces ? ` ${replaces} price${replaces > 1 ? 's' : ''} now in force for the same item and supplier would end.` : ''}${newSuppliers.length ? ` New supplier${newSuppliers.length > 1 ? 's' : ''}: ${newSuppliers.join(', ')}.` : ''}`,
        before: null, after, source: { type: 'document', ref: `source_document:${d.id}`, link: `/sources/${d.id}` },
        confidence: { score: 'pending', reason: 'Read from the document; every value keeps the line it came from. A person decides.' }, suggested_action: 'approve',
      },
      data: { rows },
    });
  return id;
}

// Looks at every document that has been read for prices and has no proposal yet, and makes one card for each. Safe to run again and again.
export async function proposePricesAll(dal: TenantDal): Promise<number> {
  const done = new Set((await dal.find<{ entity: string }>('audit_log', { action: 'price.proposed' })).map((e) => e.entity));
  let made = 0;
  for (const d of await dal.find<{ id: string; filename: string | null; extracted_content: Extraction | null; processing: string }>('source_documents', { processing: 'extracted' })) {
    const ex = d.extracted_content;
    if (!ex || ex.target !== 'prices' || !ex.records?.length || done.has(`source_document:${d.id}`)) continue;
    const rows = rowsOf(ex, d.id);
    if (!rows.length) continue;
    const id = await createPriceCard(dal, d, rows, ex.model, 'extract-v1');
    await appendAudit(dal, { actor: 'agent:admin', action: 'price.proposed', entity: `source_document:${d.id}`, source: `source_document:${d.id}`, after: { approval: id, prices: rows.length } });
    made++;
  }
  return made;
}

// Whoever wants to know that prices went in (the chat tells the client's chat that a price someone asked a supplier for has come) registers here; the extraction
// code does not import the chat.
export type PricesAdded = (a: Actor, rows: PriceRow[]) => Promise<void>;
const listeners: PricesAdded[] = [];
export const onPricesAdded = (f: PricesAdded) => { listeners.push(f); };

// When the card is approved the prices go in. Each keeps the line it was read from; a still-valid price for the same supplier and item ends the day before.
export async function applyPriceBook(a: Actor, ap: ApprovalRow): Promise<void> {
  const rows = ((ap.payload as { rows?: PriceRow[] } | null)?.rows ?? []);
  const today = new Date().toISOString().slice(0, 10), dayBefore = (d: string) => new Date(Date.parse(d) - 86_400_000).toISOString().slice(0, 10);
  let added = 0, ended = 0;
  for (const r of rows) {
    let [sup] = (await a.dal.find<{ id: string; name: string }>('counterparties', { type: 'supplier' })).filter((s) => s.name.toLowerCase() === r.supplier.toLowerCase());
    if (!sup) { sup = { id: randomUUID(), name: r.supplier }; await a.dal.insert('counterparties', { id: sup.id, type: 'supplier', name: r.supplier, terms: {} }); }
    const start = r.valid_from ?? today;
    for (const p of await a.dal.find<{ id: string; item: string; valid_to: Date | string | null }>('prices', { counterparty_id: sup.id })) {
      const to = p.valid_to ? (p.valid_to instanceof Date ? p.valid_to.toISOString() : String(p.valid_to)).slice(0, 10) : null;
      if (p.item.toLowerCase() === r.item.toLowerCase() && (!to || to >= start)) { await a.dal.update('prices', { valid_to: dayBefore(start) }, { id: p.id }); ended++; }
    }
    await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup.id, item: r.item, value: r.value, currency: r.currency, unit: r.unit, valid_from: r.valid_from, valid_to: r.valid_to, source_reference: r.ref });
    added++;
  }
  await appendAudit(a.dal, { actor: a.profileId, action: 'price.book_updated', entity: `approval:${ap.id}`, source: ap.proposal.source.ref, after: { added, ended } });
  for (const f of listeners) await f(a, rows).catch(() => undefined); // telling someone never undoes the prices going in
}
onApproved(PRICE_STEP, applyPriceBook);

// For the one-minute sweep: a safety net about once an hour per organisation (the pulls, syncs and uploads already call it as they finish).
const lastRun = new Map<string, number>();
export async function proposePricesOften(dal: TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < 3_600_000) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return proposePricesAll(dal);
}
