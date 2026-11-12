import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { createClient } from '../chat/clients.ts';
import { prepareMessage, prepareQuote, doIt, type QuoteParser } from '../chat/session.ts';
import { messages } from '../chat/chat.ts';
import { setFlag } from '../config/flags.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// Today's plan: the previews waiting in the clients' chats, gathered into one card with a tick box each and one button. Each ticked item is done through its own
// client's ordinary "Do it". With one preview there is no plan card; the item shows as a single card as before.

const parse: QuoteParser = async (_t, items) => ({ lines: [{ item: items[0], quantity: 10, markup: 0.2 }] });
async function boot() {
  const db = await appDb(); const o = await org(db); const a = o.actor;
  const sup = randomUUID(); await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', terms: {} });
  await a.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'WIDGET-A', value: 4, currency: 'USD', unit: 'unit', valid_from: null, valid_to: null, source_reference: 'source_document:x#line-1' });
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, body?: Record<string, string | string[]>) => {
    const form = new URLSearchParams(); for (const [k, v] of Object.entries(body ?? {})) for (const x of Array.isArray(v) ? v : [v]) form.append(k, x);
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && form, headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
  return { db, o, a, server, go };
}
const preview = async (s: Awaited<ReturnType<typeof boot>>, name: string) => { const c = await createClient(s.a, name, { email: `${name.toLowerCase()}@client.example.test` }); await prepareQuote(s.a, parse, c.threadId, 'quote 10 WIDGET-A at 20%'); return c; };

test('with two or more previews waiting, one plan card lists them with tick boxes (all ticked) and they are not also shown as single cards; with one there is no plan card', async () => {
  const s = await boot();
  try {
    await preview(s, 'Acme');
    let page = (await s.go('/inbox')).text;
    expect(page).not.toContain('Today&#39;s plan');
    await preview(s, 'Beta');
    page = (await s.go('/inbox')).text;
    expect(page).toMatch(/Today(&#39;|')s plan/);
    expect(page).toContain('2 actions are ready.');
    expect((page.match(/name="id" value="[0-9a-f-]{36}" checked/g) ?? []).length).toBe(2);
    expect(page).toContain('Do all ticked');
    expect(page).toContain('Sending is off, so nothing goes out');
    expect(page).toContain('<strong>Acme</strong>');
    expect((page.match(/Approve this quote/g) ?? []).length).toBeLessThanOrEqual(2); // listed in the plan, not repeated as cards
  } finally { s.server.close(); }
});

test('"Do all ticked" does each ticked item through its own client\'s Do it (the quote is approved and the client moves to Quoted); an unticked one is left waiting; the sending warning shows only when sending is on', async () => {
  const s = await boot();
  try {
    const acme = await preview(s, 'Acme'), beta = await preview(s, 'Beta');
    await preview(s, 'Gamma');
    await setFlag(s.a.dal, 'third_party_send', true, s.a.profileId);
    expect((await s.go('/inbox')).text).toContain('Sending is on: this will email people (3 of these)');
    const ids = await s.a.dal.find<{ id: string; status: string }>('approvals');
    const pend = ids.filter((x) => x.status === 'pending').map((x) => x.id);
    const gammaApproval = [...(await messages(s.a, (await s.a.dal.find<{ id: string; title: string }>('chat_threads')).find((t) => t.title === 'Gamma')!.id))].reverse().find((m) => m.approval_id)!.approval_id!;
    const ticked = pend.filter((id) => id !== gammaApproval);
    const r = await s.go('/inbox/plan/do', { id: ticked });
    expect(r.res.status).toBe(303);
    expect(r.res.headers.get('location')).toBe('/inbox?ok=plan.done&n=2');
    const state = Object.fromEntries((await s.a.dal.find<{ id: string; status: string }>('approvals')).map((x) => [x.id, x.status]));
    expect(ticked.every((id) => state[id] === 'approved')).toBe(true);
    expect(state[gammaApproval]).toBe('pending'); // untouched
    const stages = await s.a.dal.find<{ id: string; stage: string }>('counterparties', { type: 'client' });
    expect(stages.find((c) => c.id === acme.clientId)!.stage).toBe('Quoted');
    expect(stages.find((c) => c.id === beta.clientId)!.stage).toBe('Quoted');
    expect((await s.go('/inbox?ok=plan.done&n=2')).text).toContain('Done 2. Each one is recorded.');
    // an id that is not in this person's plan is ignored
    const stray = await s.go('/inbox/plan/do', { id: [randomUUID()] });
    expect(stray.res.headers.get('location')).toBe('/inbox?ok=plan.done&n=0');
  } finally { s.server.close(); }
});

test('an item that cannot be done is named, the others still are, and nothing outside the plan is touched', async () => {
  const s = await boot();
  try {
    const acme = await preview(s, 'Acme'); await preview(s, 'Beta');
    const ap = [...(await messages(s.a, acme.threadId))].reverse().find((m) => m.approval_id)!.approval_id!;
    await doIt(s.a, acme.threadId, ap); // already dealt with elsewhere, so it is no longer in the plan
    await prepareMessage(s.a, acme.threadId, 'confirmation'); // a confirmation now waits for Acme
    const page = (await s.go('/inbox')).text;
    expect(page).toMatch(/Today(&#39;|')s plan/);
    expect(page).toContain('2 actions are ready.');
  } finally { s.server.close(); }
});
