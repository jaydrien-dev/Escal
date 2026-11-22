import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { fileNew, fileOutput, filingCsv, filingJson, filingView } from '../agents/filing.ts';
import { messages, send, type ChatDeps } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import type { QuoteParser } from '../chat/session.ts';
import type { Jev } from '../decisions/jev.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

// These tests cover the privacy layer, which is OFF by default (founder, 15 Nov 2026); they run with it switched on (PRIVACY_RULES=1).
beforeAll(() => { process.env.PRIVACY_RULES = '1'; }); afterAll(() => { delete process.env.PRIVACY_RULES; });

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee');
  const employee = await authenticate(db, emp.token);
  const sup = randomUUID();
  await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Gamma', terms: {} });
  await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 10, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
  return { db, admin, employee };
}
const quoter: QuoteParser = async (text, items) => { const item = items.find((i) => text.includes(i)); return item ? { lines: [{ item, quantity: 5, markup: 0.1 }] } : { lines: [] }; };
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'quote', confidence: 0.95 } } }; } } });
const deps = { jev, quoter, writer: undefined as never } as ChatDeps;
const year = new Date().getUTCFullYear();

test('a real quote gets its code the moment it is drafted, shown in the preview, filed under its client, and the Admin helper is the one who filed it', async () => {
  const { admin, employee } = await setup();
  const { threadId } = await createClient(employee, 'Acme');
  await send(employee, deps, 'quote him item-one', threadId);
  const last = (await messages(employee, threadId)).at(-1)!;
  expect(last.content).toContain(`Here is the quote QUO-${year}-0001 for Acme`);
  const [row] = await admin.dal.find<{ code: string; folder: string; filed_by: string }>('filing_codes', { kind: 'quote' });
  expect(row).toMatchObject({ code: `QUO-${year}-0001`, folder: 'Clients/Acme/Quotes', filed_by: 'agent:admin' });
  await send(employee, deps, 'quote him item-one', threadId);
  expect((await messages(employee, threadId)).at(-1)!.content).toContain(`QUO-${year}-0002`);
  expect((await admin.dal.find<{ action: string; actor: string }>('audit_log', { action: 'filing.assigned' })).every((e) => e.actor === 'agent:admin')).toBe(true);
});

test('codes are unique and in order even when many things are filed at once, filing the same thing twice gives the same code, and a code can never be changed or deleted', async () => {
  const { admin } = await setup();
  const codes = await Promise.all(Array.from({ length: 8 }, (_, i) => fileOutput(admin, { kind: 'document', ref: `source_document:${i}`, title: `File ${i}`, folder: 'Documents/pdf' })));
  expect(new Set(codes).size).toBe(8);
  expect([...codes].sort()).toEqual(Array.from({ length: 8 }, (_, i) => `DOC-${year}-${String(i + 1).padStart(4, '0')}`));
  expect(await fileOutput(admin, { kind: 'document', ref: 'source_document:3', title: 'again', folder: 'Documents/pdf' })).toBe(codes[3]);
  const [row] = await admin.dal.find<{ id: string }>('filing_codes');
  await expect(admin.dal.update('filing_codes', { title: 'changed' }, { id: row.id })).rejects.toThrow();
  await expect(fileOutput(admin, { kind: 'nonsense', ref: 'x', title: 'x', folder: 'x' })).rejects.toThrow(/nothing to file/);
});

test('the sweep files documents, memory, jobs and messages that were made without a code, and a second sweep files nothing new', async () => {
  const { admin } = await setup();
  const fact = randomUUID();
  await admin.dal.insert('source_documents', { id: randomUUID(), type: 'text', filename: 'terms.txt', file_path: `${admin.dal.tenantId}/a.txt`, content_hash: 'h1' });
  await admin.dal.insert('memory_items', { id: fact, type: 'fact', entity_key: 'supplier-gamma', field: 'lead time', value: JSON.stringify('5 days'), source_reference: 'source_document:t#1', trust_level: 'verified', status: 'current', author: admin.profileId });
  const n = await fileNew(admin);
  expect(n).toBeGreaterThanOrEqual(3); // the supplier price made in setup, the document, the fact
  const v = await filingView(admin);
  expect(v.entries.map((e) => e.folder)).toEqual(expect.arrayContaining(['Documents/text', 'Memory/supplier-gamma']));
  expect(await fileNew(admin)).toBe(0);
});

test('an employee does not see uploaded documents on the filing page; an admin does; the tree and both downloads match what each may see', async () => {
  const { admin, employee } = await setup();
  await admin.dal.insert('source_documents', { id: randomUUID(), type: 'text', filename: 'private.txt', file_path: `${admin.dal.tenantId}/p.txt`, content_hash: 'h2' });
  await createClient(employee, 'Acme');
  const mine = await filingView(employee), theirs = await filingView(admin);
  expect(mine.entries.some((e) => e.kind === 'document')).toBe(false);
  expect(theirs.entries.some((e) => e.kind === 'document')).toBe(true);
  expect(theirs.tree.children.map((c) => c.name)).toContain('Documents');
  expect((await filingView(admin, 'private')).entries.map((e) => e.title)).toEqual(['private.txt']); // search by name
  const csv = filingCsv(theirs);
  expect(csv).toContain('Code,What it is,Kind,Folder,Filed on');
  expect(csv).toContain('private.txt');
  expect(JSON.parse(filingJson(theirs)).codes.length).toBe(theirs.entries.length);
});

test('one business never sees or shares the numbers of another', async () => {
  const { db, admin } = await setup();
  await fileOutput(admin, { kind: 'quote', ref: 'quote:a', title: 'A', folder: 'Clients/A/Quotes' });
  const other = await org(db, 'other@x.test');
  expect(await other.actor.dal.find('filing_codes')).toEqual([]);
  expect(await fileOutput(other.actor, { kind: 'quote', ref: 'quote:a', title: 'B', folder: 'Clients/B/Quotes' })).toBe(`QUO-${year}-0001`); // its own count, from 1
  expect((await admin.dal.find('filing_codes')).length).toBe(1);
});

test('the filing page draws the tree with every code, escapes names, has both downloads, and reads in all three languages', async () => {
  const { admin, employee } = await setup();
  const { filingPage } = await import('../web/filing.ts');
  await createClient(employee, '<b>Acme</b> & Sons');
  await fileOutput(admin, { kind: 'quote', ref: 'quote:z', title: 'Quote for <b>Acme</b> & Sons', folder: 'Clients/<b>Acme</b> & Sons/Quotes' });
  for (const lang of ['en', 'ms', 'zh'] as const) {
    const html = filingPage({ lang, path: '/filing' }, await filingView(admin));
    expect(html).toContain(`QUO-${year}-0001`);
    expect(html).toContain('href="/filing/export.csv"');
    expect(html).toContain('href="/filing/export.json"');
    expect(html).not.toContain('<b>Acme</b>');
    expect(html).not.toContain('TODO-TRANSLATE');
  }
  expect(filingPage({ lang: 'en', path: '/filing' }, await filingView(employee, 'nothing like this'))).toContain('Nothing is filed yet');
});

test('a quote opens as a printable document with its code, the business details and terms, client-facing numbers only; a draft says so; a quote from another business or a bad id does not open', async () => {
  const { admin, employee } = await setup();
  const { quoteDoc, quotePage } = await import('../web/quote.ts');
  const { setCompany, getCompany } = await import('../chat/company.ts');
  const { threadId } = await createClient(employee, 'Acme');
  await send(employee, deps, 'quote him item-one', threadId);
  const [q] = await admin.dal.find<{ id: string }>('quotes');
  await setCompany(admin, { name: 'Sample Trading', details: 'Unit 5, Example Road\nReg 123', terms: 'Valid for the time stated by us.' });
  await expect(setCompany(employee, { name: 'x', details: '', terms: '' })).rejects.toThrow();
  await expect(setCompany(admin, { name: '<b>x</b>', details: '', terms: '' })).rejects.toThrow(/plain text/);
  expect((await getCompany(employee)).name).toBe('Sample Trading');
  const doc = await quoteDoc(employee, q.id);
  const html = quotePage({ lang: 'en', path: `/quote/${q.id}` }, doc);
  expect(html).toContain(`QUO-${year}-0001`);
  expect(html).toContain('Sample Trading');
  expect(html).toContain('Unit 5, Example Road<br>Reg 123');
  expect(html).toContain('Valid for the time stated by us.');
  expect(html).toContain('Not approved yet'); // still a draft
  expect(html).toContain('5 kg');
  expect(JSON.stringify(doc)).not.toMatch(/cost|margin/i); // never what it cost us
  expect(html.slice(html.indexOf('<article class="doc">'), html.indexOf('</article>'))).not.toMatch(/cost|margin/i);
  await expect(quoteDoc(employee, 'not-an-id')).rejects.toThrow(/does not exist/);
  const other = await org(await appDb(), 'z@x.test');
  await expect(quoteDoc(other.actor, q.id)).rejects.toThrow(/does not exist/);
});
