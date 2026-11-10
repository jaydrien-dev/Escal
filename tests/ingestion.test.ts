import { readdirSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createWorkflow, getApproval } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import { extractDocument, validateRecord, type Extraction, type RawRecord } from '../extraction/extract.ts';
import { checkOrderConfirmation } from '../extraction/confirmation.ts';
import { addEntry, proposeEntry, reviewEntry, reviewQueue, setGlossaryAccess } from '../extraction/glossary.ts';
import { parseEml } from '../ingestion/eml.ts';
import { ingest, ingestText } from '../ingestion/ingest.ts';
import { pendingRouter, processPending, receive } from '../ingestion/pipeline.ts';
import { reconcile } from '../ingestion/reconcile.ts';
import { readXlsx } from '../ingestion/xlsx.ts';
import { fixture, fixtureAssist, seedQuote, storage, type QuoteOpts } from './fixtures.ts';
import { addMember, appDb, org } from './helpers.ts';

async function setup() {
  const db = await appDb();
  const o = await org(db);
  return { db, ...o, a: o.actor, st: storage(), assist: fixtureAssist(o.actor) };
}

const extracted = async (a: Awaited<ReturnType<typeof setup>>['a'], id: string) =>
  (await a.dal.find<{ extracted_content: Extraction }>('source_documents', { id }))[0].extracted_content;

test('each fixture type ingests end to end with a source on every value', async () => {
  const { a, st, assist } = await setup();
  const cases: [string, number][] = [
    ['multi-supplier.eml', 3], ['amendment.eml', 1], ['mid-validity-change.eml', 2], ['mixed-language.eml', 2],
    ['pasted.txt', 1], ['prices.xlsx', 2], ['screenshot.png', 1],
  ];
  for (const [name, n] of cases) {
    const r = await receive(a, st, assist, pendingRouter, { filename: name, bytes: fixture(name) });
    const ex = r.extractions[r.ingested.id];
    expect(ex.status, name).toBe('extracted');
    expect(ex.rejected, name).toEqual([]);
    expect(ex.records, name).toHaveLength(n);
    for (const rec of ex.records) {
      for (const f of Object.values(rec.fields)) {
        expect(f.source.document_id).toBe(r.ingested.id);
        expect(f.source.location).not.toBe('');
        expect(f.confidence).toBe('pending'); // Jev scores arrive in Session 4
      }
    }
    expect((await extracted(a, r.ingested.id)).records).toHaveLength(n); // and it is stored
  }

  // The email with a PDF attachment: the PDF is stored as its own document and extracted.
  const r = await receive(a, st, assist, pendingRouter, { filename: 'pdf-attachment.eml', bytes: fixture('pdf-attachment.eml') });
  expect(r.ingested.attachments).toHaveLength(1);
  const pdf = r.ingested.attachments[0];
  expect(pdf.type).toBe('pdf');
  const [row] = await a.dal.find<{ parent_id: string }>('source_documents', { id: pdf.id });
  expect(row.parent_id).toBe(r.ingested.id);
  expect(r.extractions[pdf.id].records[0].fields.value).toMatchObject({ value: 3.8, source: { document_id: pdf.id, location: 'page 1, line 2' } });
});

test('hard-case fixtures exist: amendment, mid-validity change, pdf attachment, screenshot, multi-supplier, mixed language', () => {
  const names = readdirSync(join(import.meta.dirname, '..', 'fixtures', 'synthetic'));
  for (const f of ['amendment.eml', 'mid-validity-change.eml', 'pdf-attachment.eml', 'screenshot.png', 'multi-supplier.eml', 'mixed-language.eml']) {
    expect(names).toContain(f);
  }
});

test('ingesting the same file twice stores it once', async () => {
  const { a, st, assist } = await setup();
  const first = await receive(a, st, assist, pendingRouter, { filename: 'multi-supplier.eml', bytes: fixture('multi-supplier.eml') });
  const again = await receive(a, st, assist, pendingRouter, { filename: 'renamed-copy.eml', bytes: fixture('multi-supplier.eml') });
  expect(first.ingested.duplicate).toBe(false);
  expect(again.ingested).toMatchObject({ id: first.ingested.id, duplicate: true });
  expect(again.extractions).toEqual({}); // not processed twice
  expect(await a.dal.find('source_documents')).toHaveLength(1);
  const [d] = await a.dal.find<{ content_hash: string; file_path: string }>('source_documents');
  expect(d.content_hash).toMatch(/^[0-9a-f]{64}$/);
  expect(d.file_path.startsWith(`${a.dal.tenantId}/`)).toBe(true);
  expect((await listAudit(a.dal)).map((e) => e.action)).toContain('document.duplicate_ignored');

  // The same PDF as an attachment and on its own is also one document.
  const att = await receive(a, st, assist, pendingRouter, { filename: 'pdf-attachment.eml', bytes: fixture('pdf-attachment.eml') });
  const alone = await ingest(a, st, { filename: 'price-sheet.pdf', bytes: fixture('price-sheet.pdf') });
  expect(alone).toMatchObject({ id: att.ingested.attachments[0].id, duplicate: true });
});

test('the same file in two organisations is stored separately and not visible across them', async () => {
  const { a, st, assist, db } = await setup();
  const other = await org(db, 'b@y.test');
  await ingest(a, st, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  const b = await ingest(other.actor, st, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  expect(b.duplicate).toBe(false);
  expect(await a.dal.find('source_documents')).toHaveLength(1);
  expect(await other.actor.dal.find('source_documents', { id: (await a.dal.find<{ id: string }>('source_documents'))[0].id })).toEqual([]);
  await expect(extractDocument(other.actor, st, assist, (await a.dal.find<{ id: string }>('source_documents'))[0].id)).rejects.toThrow(/no such document/);
});

test('a value with no source reference fails validation', async () => {
  const src = { kind: 'text', lines: ['Supplier Alpha WIDGET-A 4.20 USD'] };
  const good: RawRecord = {
    item: { value: 'WIDGET-A', location: 'line 1' }, value: { value: 4.2, location: 'line 1' }, currency: { value: 'USD', location: 'line 1' },
  };
  expect(validateRecord('d1', 'prices', good, src)).toMatchObject({ fields: { value: { source: { document_id: 'd1', location: 'line 1' } } } });
  for (const location of [undefined, '', '   ', 7]) {
    expect(validateRecord('d1', 'prices', { ...good, value: { value: 4.2, location } }, src)).toBe('no source reference for value');
  }
  expect(validateRecord('d1', 'prices', { ...good, value: { value: 4.2, location: 'line 9' } }, src)).toMatch(/does not exist/);
  expect(validateRecord('d1', 'prices', { ...good, value: { value: 9.99, location: 'line 1' } }, src)).toMatch(/not at its source location/);
  expect(validateRecord('d1', 'prices', { ...good, extra: { value: 1, location: 'line 1' } }, src)).toBe('unknown field extra');
  const noValue = { ...good }; delete noValue.value;
  expect(validateRecord('d1', 'prices', noValue, src)).toBe('missing value');
});

test('the pipeline stores nothing for a value without a source, and says why', async () => {
  const { a, st } = await setup();
  const assist = fixtureAssist(a, (_n, recs) => recs.map((r, i) => (i === 0 ? { ...r, value: { value: 4.2 } } : r)));
  const r = await receive(a, st, assist, pendingRouter, { filename: 'multi-supplier.eml', bytes: fixture('multi-supplier.eml') });
  const ex = r.extractions[r.ingested.id];
  expect(ex.records).toHaveLength(2);
  expect(ex.rejected).toEqual([expect.objectContaining({ reason: 'no source reference for value' })]);
});

test('a failed extraction is kept with its reason for a person; nothing is guessed', async () => {
  const { a, st } = await setup();
  const assist = { ...fixtureAssist(a), extract: async () => { throw new Error('model unavailable'); } };
  const r = await receive(a, st, assist, pendingRouter, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  expect(r.extractions[r.ingested.id]).toMatchObject({ status: 'failed', reason: 'model unavailable', records: [] });
  expect((await listAudit(a.dal)).map((e) => e.action)).toContain('document.extraction_failed');
});

test('routing goes through the interface; with no Jev, or a failing router, a person decides', async () => {
  const { a, st, assist } = await setup();
  const r1 = await receive(a, st, assist, pendingRouter, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  expect(r1.route).toMatchObject({ routed: false });
  const r2 = await receive(a, st, assist, async () => { throw new Error('timeout'); }, { filename: 'amendment.eml', bytes: fixture('amendment.eml') });
  expect(r2.route).toEqual({ routed: false, reason: 'Routing failed: timeout' });
  const r3 = await receive(a, st, assist, async () => ({ routed: true, label: 'document', confidence: 'pending' }), { filename: 'mixed-language.eml', bytes: fixture('mixed-language.eml') });
  expect(r3.route).toMatchObject({ routed: true, label: 'document' });
  const acts = (await listAudit(a.dal)).map((e) => e.action);
  expect(acts.filter((x) => x === 'document.needs_human')).toHaveLength(2);
  expect(acts).toContain('document.routed');
});

test('nothing is refused: a file we cannot read is kept as opaque, and a renamed file is not trusted', async () => {
  const { a, st, assist } = await setup();
  for (const [filename, body] of [['x.docx', 'x'], ['fake.pdf', 'not a pdf'], ['fake.png', 'not a png'], ['tool.exe', 'MZ']]) {
    expect(await ingest(a, st, { filename, bytes: Buffer.from(body) }), filename).toMatchObject({ type: 'opaque', duplicate: false });
  }
  const rows = await a.dal.find<{ processing: string; file_path: string; filename: string }>('source_documents');
  expect(rows).toHaveLength(4);
  expect(rows.every((r) => r.processing === 'unreadable' && r.file_path.endsWith('.bin'))).toBe(true);
  expect(rows.map((r) => r.filename).sort()).toEqual(['fake.pdf', 'fake.png', 'tool.exe', 'x.docx']); // the name the person gave is kept
  const r = await receive(a, st, assist, pendingRouter, { filename: 'notes.docx', bytes: Buffer.from('PK word file') });
  expect(r.extractions[r.ingested.id]).toMatchObject({ status: 'failed', records: [] });
  expect((await a.dal.find<{ processing: string }>('source_documents', { id: r.ingested.id }))[0].processing).toBe('unreadable');
  expect((await ingestText(a, st, 'Supplier Alpha WIDGET-A 4.20 USD')).type).toBe('text');
});

test('the retry queue extracts what is stored, retries what failed, and leaves unreadable files alone', async () => {
  const { a, st, assist } = await setup();
  const state = async (id: string) => (await a.dal.find<{ processing: string }>('source_documents', { id }))[0].processing;
  const good = await ingest(a, st, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  const opaque = await ingest(a, st, { filename: 'x.docx', bytes: Buffer.from('x') });
  expect(await state(good.id)).toBe('stored'); // the original is safe before anything is read
  let down = true;
  const flaky = { ...assist, extract: async (r: Parameters<typeof assist.extract>[0]) => { if (down) throw new Error('model unavailable'); return assist.extract(r); } };
  expect(await processPending(a, st, flaky)).toEqual({ extracted: 0, failed: 1 });
  expect(await state(good.id)).toBe('failed');
  down = false;
  expect(await processPending(a, st, flaky)).toEqual({ extracted: 1, failed: 0 });
  expect(await state(good.id)).toBe('extracted');
  expect(await processPending(a, st, flaky)).toEqual({ extracted: 0, failed: 0 }); // nothing left to do
  expect(await state(opaque.id)).toBe('unreadable');
});

test('readers: eml headers and attachments, xlsx cells', () => {
  const mixed = parseEml(fixture('mixed-language.eml'));
  expect(mixed.subject).toBe('价格更新 Harga baru WIDGET-A');
  expect(mixed.text).toContain('新价格');
  const withPdf = parseEml(fixture('pdf-attachment.eml'));
  expect(withPdf.text).toContain('attached price sheet');
  expect(withPdf.attachments.map((x) => x.filename)).toEqual(['price-sheet.pdf']);
  expect(withPdf.attachments[0].bytes.equals(fixture('price-sheet.pdf'))).toBe(true);
  expect(readXlsx(fixture('prices.xlsx')).find((c) => c.address === 'C2')).toEqual({ sheet: 'Prices', address: 'C2', value: '1250.5' });
});

test('glossary: people apply at once, agent entries wait for a person', async () => {
  const { a, st, db, assist } = await setup();
  const e = await addMember(db, a, 'e@x.test', 'employee');
  const { authenticate } = await import('../accounts/accounts.ts');
  const emp = await authenticate(db, e.token);

  const human = await addEntry(emp, { term: "MOQ", meaning: 'minimum order quantity', language: 'en' });
  const agent = await proposeEntry(a.dal, { term: 'harga baru', meaning: 'new price', language: 'ms', proposedBy: 'agent:ops', source: 'source_document:x#line 5' });
  const status = async (id: string) => (await a.dal.find<{ status: string }>('glossary_entries', { id }))[0].status;
  expect(await status(human)).toBe('active');
  expect(await status(agent)).toBe('proposed');
  expect((await reviewQueue(a)).map((x) => x.id)).toEqual([agent]);

  // Not applied: the extraction assist only sees what a person has approved.
  await receive(a, st, assist, pendingRouter, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  expect(assist.calls[0].glossary).toEqual([{ term: "MOQ", meaning: 'minimum order quantity' }]);

  // The database refuses an agent entry that is active without a reviewer.
  await expect(a.dal.update('glossary_entries', { status: 'active' }, { id: agent })).rejects.toThrow();
  expect(await status(agent)).toBe('proposed');
  await expect(proposeEntry(a.dal, { term: 'x', meaning: 'y', proposedBy: a.profileId })).rejects.toThrow(/only agents/);

  await reviewEntry(emp, agent, 'approve');
  expect(await status(agent)).toBe('active');
  await expect(reviewEntry(a, agent, 'reject')).rejects.toThrow(/already reviewed/);
  const rejected = await proposeEntry(a.dal, { term: 'foo', meaning: 'bar', proposedBy: 'agent:ops' });
  await reviewEntry(a, rejected, 'reject');
  expect(await status(rejected)).toBe('rejected');

  await receive(a, st, assist, pendingRouter, { filename: 'amendment.eml', bytes: fixture('amendment.eml') });
  expect(assist.calls[1].glossary.map((g) => g.term).sort()).toEqual(["MOQ", 'harga baru']);
  const acts = (await listAudit(a.dal)).map((x) => x.action);
  expect(acts).toEqual(expect.arrayContaining(['glossary.added', 'glossary.proposed', 'glossary.active', 'glossary.rejected']));
});

async function confirm(quotePrice: number, priceOnFile: number, o: QuoteOpts = {}, over?: Parameters<typeof fixtureAssist>[1]) {
  const s = await setup();
  const assist = fixtureAssist(s.a, over);
  await seedQuote(s.a, quotePrice, priceOnFile, o);
  const wf = await createWorkflow(s.a, 'Order confirmation check');
  const r = await ingest(s.a, s.st, { filename: 'order-confirmation.eml', bytes: fixture('order-confirmation.eml') });
  return { ...s, wf, ...(await checkOrderConfirmation(s.a, s.st, assist, r.id, wf)), docId: r.id };
}

test('an order confirmation mismatch creates an approval request', async () => {
  const { a, orders, docId } = await confirm(4.2, 4.2); // confirmed 4.35 vs quote 4.20 and price on file 4.20
  expect(orders).toHaveLength(1);
  const [b] = orders;
  expect(b.status).toBe('mismatch');
  expect(b.reasons).toHaveLength(2);
  const ap = await getApproval(a.dal, b.approvalId!);
  expect(ap).toMatchObject({ status: 'pending', step_type: 'compare', kind: 'change' });
  expect(ap.proposal.change).toContain('OR-77120');
  expect(ap.proposal.before).toEqual({ quote_price: 4.2, price_on_file: 4.2, sell_price: 5, margin: 0.8 });
  expect(ap.proposal.after).toMatchObject({ confirmed_price: 4.35, margin: 0.65 }); // the supplier raised the price, our margin shrinks
  expect(ap.proposal.change).toContain('Margin on this line moves from 0.8 to 0.65.');
  expect(ap.proposal.source.ref).toBe(`source_document:${docId}#line 8`);
  const [bc] = await a.dal.find<{ status: string; confirmed_price: string; source: string }>('order_confirmations');
  expect(bc).toMatchObject({ status: 'mismatch', source: `source_document:${docId}#line 8` });
  expect(Number(bc.confirmed_price)).toBe(4.35);
  expect((await listAudit(a.dal)).map((e) => e.action)).toEqual(expect.arrayContaining(['order.mismatch', 'approval.created']));
});

test('an order confirmation that matches creates no approval; other mismatches are caught too', async () => {
  const ok = await confirm(4.35, 4.35);
  expect(ok.orders[0]).toMatchObject({ status: 'matched', reasons: [], notes: [] });
  expect(ok.orders[0].approvalId).toBeUndefined();
  expect(await ok.a.dal.find('approvals')).toHaveLength(0);

  const stale = await confirm(4.35, 4.1); // the quote agrees, but the price on file has moved
  expect(stale.orders[0].reasons).toEqual(['Confirmed 4.35 but the price on file is 4.1.']);
  expect(stale.orders[0].approvalId).toBeDefined();

  const cur = await confirm(4.35, 4.35, { currency: 'SGD' });
  expect(cur.orders[0].reasons[0]).toContain('SGD');

  const per = await confirm(4.35, 4.35, { unit: 'per case' }); // same number, different basis
  expect(per.orders[0].reasons).toEqual(['Confirmed per unit but the price on file is per case.']);
});

test('quantity and validity dates are checked; terms and unstated fields are notes only', async () => {
  const qty = await confirm(4.35, 4.35, { quantity: 120 });
  expect(qty.orders[0].reasons).toEqual(['Confirmed quantity 100 but the quote has 120.']);

  const dates = await confirm(4.35, 4.35, { valid_to: '2026-11-30', valid_from: '2026-11-01' });
  expect(dates.orders[0].reasons).toEqual([
    'Confirmed start date 2026-11-05 but the quote has 2026-11-01.', 'Confirmed end date 2026-11-15 but the quote has 2026-11-30.',
  ]);

  // Different payment terms: shown to the approver, not a mismatch, so nothing is raised on its own.
  const terms = await confirm(4.35, 4.35, { terms: { payment_terms: '30 days', delivery_terms: '7 days from order' } });
  expect(terms.orders[0]).toMatchObject({ status: 'matched', reasons: [] });
  expect(terms.orders[0].notes).toEqual(['Payment terms: the confirmation says 14 days, the supplier on file has 30 days.']);
  expect(terms.orders[0].approvalId).toBeUndefined();

  // Not stated: the confirmation leaves out quantity and the end date. A note, not a mismatch.
  const gaps = await confirm(4.35, 4.35, {}, (_n, recs) => recs.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'quantity' && k !== 'valid_to'))));
  expect(gaps.orders[0]).toMatchObject({ status: 'matched', reasons: [] });
  expect(gaps.orders[0].notes).toEqual(['Quantity is not stated in the confirmation.', 'The end date is not stated in the confirmation.']);

  // Notes travel with a real mismatch, on the card.
  const both = await confirm(4.2, 4.2, { terms: { payment_terms: '30 days' } });
  expect((await getApproval(both.a.dal, both.orders[0].approvalId!)).proposal.change).toContain('Also note: Payment terms: the confirmation says 14 days');
});

test('a date that is not YYYY-MM-DD is refused', () => {
  const src = { kind: 'text', lines: ['Order OR-1 WIDGET-A 4.35 USD 5 Nov'] };
  const rec = { order_reference: { value: 'OR-1', location: 'line 1' }, item: { value: 'WIDGET-A', location: 'line 1' },
    confirmed_price: { value: 4.35, location: 'line 1' }, currency: { value: 'USD', location: 'line 1' }, valid_from: { value: '5 Nov', location: 'line 1' } };
  expect(validateRecord('d1', 'order', rec, src)).toBe('valid_from must be a date as YYYY-MM-DD');
});

test('an order confirmation with no quote on file is a mismatch, and re-checking does not duplicate it', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.a, 'Order confirmation check');
  const r = await ingest(s.a, s.st, { filename: 'order-confirmation.eml', bytes: fixture('order-confirmation.eml') });
  const first = await checkOrderConfirmation(s.a, s.st, s.assist, r.id, wf);
  expect(first.orders[0]).toMatchObject({ status: 'mismatch', reasons: ['No quote 11111111-1111-4111-8111-111111111111 on file.'] });
  const again = await checkOrderConfirmation(s.a, s.st, s.assist, r.id, wf);
  expect(again.orders).toEqual([]);
  expect(await s.a.dal.find('approvals')).toHaveLength(1);
});

test('glossary editing can be restricted to admins, and the change is audited', async () => {
  const { a, db } = await setup();
  const e = await addMember(db, a, 'e@x.test', 'employee');
  const { authenticate } = await import('../accounts/accounts.ts');
  const emp = await authenticate(db, e.token);
  const agent = await proposeEntry(a.dal, { term: 'a', meaning: 'b', proposedBy: 'agent:ops' });

  await addEntry(emp, { term: 'MOQ', meaning: 'minimum order quantity' }); // default: any employee
  await expect(setGlossaryAccess(emp, 'admin_only')).rejects.toThrow(); // only an admin changes the setting
  await setGlossaryAccess(a, 'admin_only');
  await expect(addEntry(emp, { term: 'PO', meaning: 'purchase order' })).rejects.toThrow();
  await expect(reviewEntry(emp, agent, 'approve')).rejects.toThrow();
  expect((await reviewQueue(a)).map((x) => x.id)).toEqual([agent]); // still waiting
  await addEntry(a, { term: 'PO', meaning: 'purchase order' });
  await reviewEntry(a, agent, 'approve');

  await setGlossaryAccess(a, 'any_employee');
  await addEntry(emp, { term: 'PI', meaning: 'proforma invoice' });
  expect((await listAudit(a.dal)).filter((x) => x.action === 'org.updated')).toHaveLength(2);
});

test('the same words in other bytes are stored and linked, not read again; attachments are still kept', async () => {
  const { a, st, assist } = await setup();
  const first = await receive(a, st, assist, pendingRouter, { filename: 'one.txt', bytes: fixture('pasted.txt') });
  const words = fixture('pasted.txt').toString('utf8');
  const fwd = await receive(a, st, assist, pendingRouter, { filename: 'fwd.txt', bytes: Buffer.from(`> earlier reply\n${words.toUpperCase()}\n\n`) });
  expect(fwd.ingested).toMatchObject({ duplicate: false, nearDuplicateOf: first.ingested.id });
  expect(fwd.extractions).toEqual({}); // not read twice
  const [row] = await a.dal.find<{ processing: string; duplicate_of: string }>('source_documents', { id: fwd.ingested.id });
  expect(row).toMatchObject({ processing: 'duplicate', duplicate_of: first.ingested.id });
  expect(await a.dal.find('source_documents')).toHaveLength(2); // both originals are kept
  expect((await processPending(a, st, assist))).toEqual({ extracted: 0, failed: 0 }); // and the queue leaves it alone
  expect((await listAudit(a.dal)).map((e) => e.action)).toContain('document.near_duplicate');
  // A short note is never treated as a copy of another short note.
  const x = await ingest(a, st, { filename: 'a.txt', bytes: Buffer.from('ok thanks') });
  const y = await ingest(a, st, { filename: 'b.txt', bytes: Buffer.from('OK thanks') });
  expect(x.nearDuplicateOf ?? y.nearDuplicateOf).toBeUndefined();
});

test('reconcile finds an original that went missing or changed, and says so in the audit log', async () => {
  const { a, st } = await setup();
  const one = await ingest(a, st, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  const two = await ingest(a, st, { filename: 'multi-supplier.eml', bytes: fixture('multi-supplier.eml') });
  const three = await ingest(a, st, { filename: 'x.docx', bytes: Buffer.from('word') });
  expect(await reconcile(a, st)).toEqual({ checked: 3, missing: [], corrupt: [] });
  const path = async (id: string) => join(st.root, (await a.dal.find<{ file_path: string }>('source_documents', { id }))[0].file_path);
  await rm(await path(one.id));
  await writeFile(await path(two.id), 'tampered');
  const r = await reconcile(a, st);
  expect(r).toEqual({ checked: 3, missing: [one.id], corrupt: [two.id] });
  expect(r.missing).not.toContain(three.id);
  expect((await listAudit(a.dal)).map((e) => e.action)).toEqual(expect.arrayContaining(['ingestion.reconciled', 'ingestion.reconcile_problem']));
});
