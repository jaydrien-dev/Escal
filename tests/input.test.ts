import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { alertsFor, registerLoop, runLoops } from '../agents/loops.ts';
import { STANDING } from '../agents/standing.ts';
import { approve } from '../approvals/approvals.ts';
import { messages } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import { prepareQuote, prepareRepeat, type QuoteParser } from '../chat/session.ts';
import { importPasted, parseClients, parsePrices, parseTable } from '../ingestion/csvimport.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// Getting things in without typing: a pasted spreadsheet becomes one card, "same as last time" repeats a quote through the same price rules, and the
// platform suggests quoting the clients who are waiting for a first quote.

async function boot() {
  const db = await appDb();
  const o = await org(db);
  const st = storage();
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, st, 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, body?: Record<string, string>) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
  return { db, o, st, server, go };
}
const pending = (a: Awaited<ReturnType<typeof boot>>['o']['actor'], step: string) => a.dal.find<{ id: string; status: string; proposal: { change: string; after: Record<string, string> } }>('approvals', { step });

test('pasted cells are read: tabs from a spreadsheet, commas and semicolons from a CSV, quotes, a leading mark and Windows line ends', () => {
  expect(parseTable('name\temail\nAnn Lee\tann@client.example.test\n')).toEqual([['name', 'email'], ['Ann Lee', 'ann@client.example.test']]);
  expect(parseTable('﻿name,email\r\n"Lee, Ann",ann@client.example.test\r\n"He said ""hi""",x@client.example.test')).toEqual([['name', 'email'], ['Lee, Ann', 'ann@client.example.test'], ['He said "hi"', 'x@client.example.test']]);
  expect(parseTable('name;email\nAnn;a@client.example.test')[1]).toEqual(['Ann', 'a@client.example.test']);
});

test('clients: usable rows are kept with their line; no name, a bad address, a name already a client and a repeat in the list are skipped with the reason', () => {
  const p = parseClients('Client,E-mail\nAnn Lee,ann@client.example.test\n,nobody@client.example.test\nBob Tan,not-an-address\nExisting Ltd,e@client.example.test\nann lee,again@client.example.test\nCy Ong,\n', [{ name: 'Existing Ltd', email: null }]);
  expect(p.rows).toEqual([{ name: 'Ann Lee', email: 'ann@client.example.test', line: 2 }, { name: 'Cy Ong', email: null, line: 7 }]);
  expect(p.skipped).toEqual([{ line: 3, why: 'no name' }, { line: 4, why: '"not-an-address" is not an email address' }, { line: 5, why: 'already a client, or twice in this list' }, { line: 6, why: 'already a client, or twice in this list' }]);
  expect(() => parseClients('email\na@b.example.test', [])).toThrow('heading called "name"');
});

test('prices: supplier, item, a price above zero and a currency are all needed and none is guessed; every kept row cites its line', () => {
  const p = parsePrices('Supplier,SKU,Price,Currency,Unit,Valid from,Valid to\nSupplier Alpha,WIDGET-A,"4,200.50",usd,per kg,2026-11-01,2026-12-31\nSupplier Alpha,WIDGET-B,5,,,,\nSupplier Alpha,WIDGET-C,free,USD,,,\nSupplier Alpha,WIDGET-D,3,USD,,01/11/2026,\n,WIDGET-E,3,USD,,,\n', 'doc1');
  expect(p.rows).toEqual([{ item: 'WIDGET-A', value: 4200.5, currency: 'USD', unit: 'kg', valid_from: '2026-11-01', valid_to: '2026-12-31', supplier: 'Supplier Alpha', ref: 'source_document:doc1#line-2' }]);
  expect(p.skipped.map((s) => s.line)).toEqual([3, 4, 5, 6]);
  expect(p.skipped[0].why).toContain('currency');
  expect(() => parsePrices('supplier,item,price\nA,B,1', 'd')).toThrow('heading for "currency"');
});

test('importing clients: one card, nothing added until it is approved; approving adds them for the whole team with the line each came from; the same list twice, an employee, and real addresses are refused', async () => {
  const s = await boot();
  try {
    const list = 'name,email\nAnn Lee,ann@client.example.test\nBob Tan,bob@client.example.test\n,orphan@client.example.test\n';
    const r = await importPasted(s.o.actor, s.st, 'clients', list);
    expect(r).toMatchObject({ rows: 2, skipped: [{ line: 4, why: 'no name' }] });
    const [card] = await pending(s.o.actor, 'client_import');
    expect(card.status).toBe('pending');
    expect(card.proposal.change).toContain('Add 2 clients from "pasted-clients.csv"?');
    expect(card.proposal.change).toContain('1 row was skipped (line 4: no name)');
    expect(card.proposal.after).toEqual({ 'Ann Lee': 'ann@client.example.test', 'Bob Tan': 'bob@client.example.test' });
    expect(await s.o.actor.dal.find('counterparties', { type: 'client' })).toHaveLength(0);
    await approve(s.o.actor, card.id);
    const clients = await s.o.actor.dal.find<{ id: string; name: string; email: string }>('counterparties', { type: 'client' });
    expect(clients.map((c) => c.name).sort()).toEqual(['Ann Lee', 'Bob Tan']);
    const imported = await s.o.actor.dal.find<{ source: string }>('audit_log', { action: 'client.imported' });
    expect(imported.map((e) => e.source).sort()).toEqual([expect.stringMatching(/^source_document:[0-9a-f-]{36}#line-2$/), expect.stringMatching(/#line-3$/)]);
    await expect(importPasted(s.o.actor, s.st, 'clients', list)).rejects.toThrow('already brought in this exact list');
    const emp = await authenticate(s.db, (await addMember(s.db, s.o.actor, 'e@x.test', 'employee')).token);
    await expect(importPasted(emp, s.st, 'clients', 'name\nZed')).rejects.toThrow('Only an admin');
    await expect(importPasted(s.o.actor, s.st, 'clients', 'name,email\nReal Person,real.person@gmail.com')).rejects.toThrow(/synthetic|real/i);
    await expect(importPasted(s.o.actor, s.st, 'clients', '   ')).rejects.toThrow('Paste the rows');
  } finally { s.server.close(); }
});

test('importing prices: one card with each price\'s line; approving puts them in the price book with those lines; rows that cannot be used are said so, and a list with none is refused', async () => {
  const s = await boot();
  try {
    const r = await importPasted(s.o.actor, s.st, 'prices', 'supplier,item,price,currency,unit\nSupplier Alpha,WIDGET-A,4.2,USD,unit\nSupplier Alpha,WIDGET-B,x,USD,unit\n');
    expect(r).toMatchObject({ rows: 1, skipped: [{ line: 3 }] });
    const [card] = await pending(s.o.actor, 'price_book_update');
    expect(card.proposal.change).toContain('Add 1 price from "pasted-prices.csv" to the price book?');
    expect(await s.o.actor.dal.find('prices')).toHaveLength(0);
    await approve(s.o.actor, card.id);
    const prices = await s.o.actor.dal.find<{ item: string; source_reference: string }>('prices');
    expect(prices).toHaveLength(1);
    expect(prices[0].source_reference).toMatch(/^source_document:[0-9a-f-]{36}#line-2$/);
    await expect(importPasted(s.o.actor, s.st, 'prices', 'supplier,item,price,currency\nA,B,0,USD')).rejects.toThrow('No usable rows');
  } finally { s.server.close(); }
});

test('Settings has a place to paste a list (admins only), and pressing the button leads to the Inbox with the card', async () => {
  const s = await boot();
  try {
    expect((await s.go('/settings')).text).toContain('Bring in a list');
    const res = await s.go('/settings/import', { kind: 'clients', text: 'name,email\nAnn Lee,ann@client.example.test' });
    expect(res.res.status).toBe(303);
    expect(res.res.headers.get('location')).toBe('/inbox?ok=import.ready');
    expect((await s.go('/inbox?ok=import.ready')).text).toContain('Add 1 client from');
    const bad = await s.go('/settings/import', { kind: 'clients', text: 'email\nx@y.example.test' });
    expect(bad.res.status).toBe(400);
  } finally { s.server.close(); }
});

const parse: QuoteParser = async (_text, items) => ({ lines: [{ item: items[0], quantity: 100, markup: 0.2 }] });

test('"same as last time" repeats the client\'s latest quote as a new preview through the same price rules; with no earlier quote it says so', async () => {
  const s = await boot();
  try {
    const sup = randomUUID(); await s.o.actor.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', terms: {} });
    await s.o.actor.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'WIDGET-A', value: 4.2, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
    const c = await createClient(s.o.actor, 'Acme', { email: 'a@acme.test' });
    await prepareRepeat(s.o.actor, c.threadId);
    expect((await messages(s.o.actor, c.threadId)).at(-1)!.content).toContain('no earlier quote');
    await prepareQuote(s.o.actor, parse, c.threadId, 'quote 100 WIDGET-A at 20%');
    const first = (await messages(s.o.actor, c.threadId)).at(-1)!.content;
    expect(first).toContain('100 × WIDGET-A at 5.04');
    await prepareRepeat(s.o.actor, c.threadId);
    const again = (await messages(s.o.actor, c.threadId)).at(-1)!;
    expect(again.content).toMatch(/Here is the quote QUO-\d{4}-\d{4} for Acme, not done yet/);
    expect(again.content).toContain('100 × WIDGET-A at 5.04');
    expect(again.approval_id).toBeTruthy();
    expect(await s.o.actor.dal.find('quotes', { client_id: c.clientId })).toHaveLength(2);
  } finally { s.server.close(); }
});

test('suggestion: clients waiting for a first quote, with prices on record, become one alert whose link opens the chat with the request typed in (never sent)', async () => {
  const s = await boot();
  const offs = STANDING.map(registerLoop);
  try {
    await createClient(s.o.actor, 'Ann Lee', { email: 'ann@client.example.test' });
    await createClient(s.o.actor, 'Bob Tan', { email: 'bob@client.example.test' });
    await runLoops(s.o.actor.dal, null);
    expect((await alertsFor(s.o.actor)).filter((x) => x.loop === 'suggest_quotes')).toHaveLength(0); // no prices yet: nothing to quote with
    const sup = randomUUID(); await s.o.actor.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', terms: {} });
    await s.o.actor.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'WIDGET-A', value: 4.2, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
    await runLoops(s.o.actor.dal, null, new Date(Date.now() + 7 * 3_600_000));
    const [al] = (await alertsFor(s.o.actor, new Date(Date.now() + 8 * 3_600_000))).filter((x) => x.loop === 'suggest_quotes');
    expect(al).toMatchObject({ agent: 'sales', lane: 'decide', link: '/chat?say=quote%20everyone%20who%20has%20not%20been%20quoted' });
    expect(al.summary).toContain('2 clients are waiting for a first quote');
    const page = (await s.go(al.link!)).text;
    expect(page).toContain('quote everyone who has not been quoted</textarea>');
    expect((await s.go('/chat?say=%3Cscript%3Ealert(1)%3C/script%3E')).text).not.toContain('<script>alert(1)');
    expect(await s.o.actor.dal.find('quotes')).toHaveLength(0); // typed in, not sent
  } finally { offs.forEach((o) => o()); s.server.close(); }
});
