import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { createApproval, onApproved, type ApprovalRow } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { createClient } from '../chat/clients.ts';
import { createPriceCard, type PriceRow } from '../extraction/priceproposal.ts';
import type { Storage } from '../extraction/extract.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { ingest } from './ingest.ts';

// Bring in a spreadsheet by pasting it (copy the cells from Excel or Sheets, or paste a CSV). No model reads it: the columns are matched by their headings,
// every row keeps its line number, and the result is ONE card in the Inbox for a person to approve, never a direct write. Identity (clients) and money
// (prices) always wait for a person. A row that cannot be used is skipped with its line and the reason, and the card says how many.
export const MAX_ROWS = 500;

// Handles quotes, doubled quotes, commas, semicolons and tabs (cells pasted from a spreadsheet are tab separated), and a leading byte-order mark.
export function parseTable(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const first = src.split('\n', 1)[0];
  const delim = [',', '\t', ';'].map((d) => [d, first.split(d).length] as const).sort((x, y) => y[1] - x[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) { if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; continue; }
    if (ch === '"' && !cell) quoted = true;
    else if (ch === delim) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; row.push(cell.trim()); cell = ''; if (row.some(Boolean)) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '');
const ALIASES: Record<string, string[]> = {
  name: ['name', 'client', 'clientname', 'company', 'customer'], email: ['email', 'emailaddress'],
  supplier: ['supplier', 'suppliername', 'vendor'], item: ['item', 'sku', 'product', 'code', 'itemcode'], value: ['price', 'unitprice', 'value', 'cost', 'amount'],
  currency: ['currency', 'ccy', 'cur'], unit: ['unit', 'uom', 'per'], valid_from: ['validfrom', 'from', 'start', 'startdate'], valid_to: ['validto', 'to', 'until', 'end', 'enddate'],
};
function columns(head: string[], want: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const w of want) { const i = head.findIndex((h) => ALIASES[w].includes(norm(h))); if (i >= 0) out[w] = i; }
  return out;
}
const day = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

export interface Skipped { line: number; why: string }
export interface Parsed<T> { rows: T[]; skipped: Skipped[] }

export function parseClients(text: string, known: { name: string; email: string | null }[]): Parsed<{ name: string; email: string | null; line: number }> {
  const t = parseTable(text), cols = columns(t[0] ?? [], ['name', 'email']);
  if (cols.name === undefined) throw new AccountError('The first row must have a heading called "name" (and optionally "email").');
  const rows: { name: string; email: string | null; line: number }[] = [], skipped: Skipped[] = [];
  const names = new Set(known.map((k) => k.name.toLowerCase())), emails = new Set(known.map((k) => k.email?.toLowerCase()).filter(Boolean) as string[]);
  t.slice(1, MAX_ROWS + 1).forEach((r, i) => {
    const line = i + 2, name = (r[cols.name] ?? '').replace(/\s+/g, ' ').slice(0, 80), email = cols.email === undefined ? '' : (r[cols.email] ?? '').toLowerCase();
    if (!name) return void skipped.push({ line, why: 'no name' });
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return void skipped.push({ line, why: `"${email}" is not an email address` });
    if (names.has(name.toLowerCase()) || (email && emails.has(email))) return void skipped.push({ line, why: 'already a client, or twice in this list' });
    names.add(name.toLowerCase()); if (email) emails.add(email);
    rows.push({ name, email: email || null, line });
  });
  if (t.length - 1 > MAX_ROWS) skipped.push({ line: MAX_ROWS + 2, why: `only the first ${MAX_ROWS} rows are read; send the rest in another list` });
  return { rows, skipped };
}

// A price needs a supplier, an item, a number above zero and a currency. None of them is guessed.
export function parsePrices(text: string, documentId: string): Parsed<PriceRow> {
  const t = parseTable(text), cols = columns(t[0] ?? [], ['supplier', 'item', 'value', 'currency', 'unit', 'valid_from', 'valid_to']);
  for (const need of ['supplier', 'item', 'value', 'currency']) if (cols[need] === undefined) throw new AccountError(`The first row needs a heading for "${need === 'value' ? 'price' : need}". Needed: supplier, item, price, currency. Optional: unit, valid_from, valid_to.`);
  const rows: PriceRow[] = [], skipped: Skipped[] = [];
  t.slice(1, MAX_ROWS + 1).forEach((r, i) => {
    const line = i + 2, cell = (k: string) => (cols[k] === undefined ? '' : r[cols[k]] ?? '');
    const supplier = cell('supplier').slice(0, 120), item = cell('item').slice(0, 120), value = Number(cell('value').replace(/,/g, '')), currency = cell('currency').toUpperCase();
    if (!supplier || !item) return void skipped.push({ line, why: 'no supplier or item' });
    if (!Number.isFinite(value) || value <= 0) return void skipped.push({ line, why: `"${cell('value')}" is not a price above zero` });
    if (!/^[A-Z]{3}$/.test(currency)) return void skipped.push({ line, why: 'no three-letter currency' });
    const from = cell('valid_from'), to = cell('valid_to');
    if ((from && !day(from)) || (to && !day(to))) return void skipped.push({ line, why: 'dates must look like 2026-11-30' });
    rows.push({ item, value, currency, unit: cell('unit').replace(/^per\s+/i, '').slice(0, 40) || null, valid_from: from || null, valid_to: to || null, supplier, ref: `source_document:${documentId}#line-${line}` });
  });
  if (t.length - 1 > MAX_ROWS) skipped.push({ line: MAX_ROWS + 2, why: `only the first ${MAX_ROWS} rows are read; send the rest in another list` });
  return { rows, skipped };
}

const CLIENT_STEP = 'client_import';
async function importWorkflow(dal: TenantDal): Promise<string> {
  const [w] = await dal.find<{ id: string }>('workflows', { name: 'Import agent' });
  if (w) return w.id;
  const id = randomUUID();
  await dal.insert('workflows', { id, name: 'Import agent' }); // ends in "agent": a helper's own, not a workflow the business built
  return id;
}
const skippedText = (s: Skipped[]) => (s.length ? ` ${s.length} row${s.length === 1 ? ' was' : 's were'} skipped (${s.slice(0, 4).map((x) => `line ${x.line}: ${x.why}`).join('; ')}${s.length > 4 ? '; ...' : ''}).` : '');

// Stores the pasted text as a source document (so every row has a place to point at), then makes the one card. Returns what the person should be told.
export async function importPasted(a: Actor, st: Storage, kind: 'clients' | 'prices', text: string): Promise<{ rows: number; skipped: Skipped[]; approval: string }> {
  if (a.role !== 'admin') throw new AccountError('Only an admin can bring in a list.');
  if (!text.trim()) throw new AccountError('Paste the rows first, with the headings on the first row.');
  const filename = `pasted-${kind}.csv`;
  const doc = await ingest(a, st, { filename, bytes: Buffer.from(text.trim() + '\n', 'utf8') }); // refuses real personal data in this build, like every other way in
  if (doc.duplicate) throw new AccountError('You already brought in this exact list. Look for its card in the Inbox.');
  if (kind === 'prices') {
    const p = parsePrices(text, doc.id);
    if (!p.rows.length) throw new AccountError(`No usable rows.${skippedText(p.skipped)}`);
    const approval = await createPriceCard(a.dal, { id: doc.id, filename }, p.rows, 'none (read by the platform from the headings)', 'csv-import-v1');
    await appendAudit(a.dal, { actor: a.profileId, action: 'price.proposed', entity: `source_document:${doc.id}`, source: `source_document:${doc.id}`, after: { approval, prices: p.rows.length, skipped: p.skipped.length } });
    return { rows: p.rows.length, skipped: p.skipped, approval };
  }
  const known = await a.dal.find<{ name: string; email: string | null }>('counterparties', { type: 'client' });
  const p = parseClients(text, known);
  if (!p.rows.length) throw new AccountError(`No new clients found.${skippedText(p.skipped)}`);
  const approval = await createApproval(a.dal, {
    workflowId: await importWorkflow(a.dal), step: CLIENT_STEP, stepType: 'update_record', createdBy: 'agent:admin', modelVersion: 'none', promptVersion: 'csv-import-v1',
    proposal: {
      change: `Add ${p.rows.length} client${p.rows.length > 1 ? 's' : ''} from "${filename}"?${skippedText(p.skipped)}`,
      before: null, after: Object.fromEntries(p.rows.slice(0, 20).map((r) => [r.name, r.email ?? 'no email yet'])), source: { type: 'document', ref: `source_document:${doc.id}`, link: `/sources/${doc.id}` },
      confidence: { score: 'pending', reason: 'Read from your list by its headings; every row keeps its line. A person decides.' }, suggested_action: 'approve',
    },
    data: { rows: p.rows, documentId: doc.id },
  });
  return { rows: p.rows.length, skipped: p.skipped, approval };
}

// When the card is approved the clients are added, each as a session the whole team can see, and each row is audited with the line it came from.
onApproved(CLIENT_STEP, async (a: Actor, ap: ApprovalRow) => {
  const { rows, documentId } = (ap.payload ?? {}) as { rows?: { name: string; email: string | null; line: number }[]; documentId?: string };
  let added = 0;
  for (const r of rows ?? []) {
    try { const c = await createClient(a, r.name, { ...(r.email && { email: r.email }), everyone: true }); added++;
      await appendAudit(a.dal, { actor: a.profileId, action: 'client.imported', entity: `counterparty:${c.clientId}`, source: `source_document:${documentId}#line-${r.line}`, after: { approval: ap.id } });
    } catch { /* a name or address that became a client in the meantime is simply left out */ }
  }
  await appendAudit(a.dal, { actor: a.profileId, action: 'client.import_done', entity: `approval:${ap.id}`, source: ap.proposal.source.ref, after: { added, asked: rows?.length ?? 0 } });
});
