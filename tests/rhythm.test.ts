import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { assign, authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { approve, canDecide, createApproval, createWorkflow, delegate, revokeDelegation } from '../approvals/approvals.ts';
import { createClient } from '../chat/clients.ts';
import { digestFor, sendDigests, useLink, type Mail, type Sender } from '../web/digest.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// The daily rhythm: the Inbox ends ("you're done for today", with what got handled), one line says whether anything is urgent, a person who is away hands
// their approvals on (their clients' quotes too), a plain change can be approved with one tap from the email, and Friday's email has the week in a line.

const proposal = (change: string, over: object = {}) => ({ change, before: null, after: { note: 'x' }, source: { type: 'x', ref: 'x:1', link: '/inbox' }, confidence: { score: 0.95, reason: 'r' }, suggested_action: 'approve' as const, ...over });
const recorder = () => { const sent: Mail[] = []; const sender: Sender = { async send(m) { sent.push(m); } }; return { sent, sender }; };
const fridayFromNow = () => { const d = new Date(); while (d.getUTCDay() !== 5) d.setUTCDate(d.getUTCDate() + 1); return d; };

async function boot() {
  const db = await appDb();
  const o = await org(db);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = () => {
    const jar: Record<string, string> = {};
    return async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
  };
  const go = session();
  await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
  return { db, o, server, go, session };
}

test('an empty Inbox says you are done and how much was handled in the last day; with items, one line says whether anything is urgent', async () => {
  const s = await boot();
  try {
    const wf = await createWorkflow(s.o.actor, 'Check');
    const id = await createApproval(s.o.actor.dal, { workflowId: wf, step: 's1', stepType: 'update_record', createdBy: 'agent:sales', proposal: proposal('Change one.') });
    let page = (await s.go('/inbox')).text;
    expect(page).toContain('Nothing urgent.');
    expect(page).not.toContain("You&#39;re done for today");
    await approve(s.o.actor, id);
    page = (await s.go('/inbox')).text;
    expect(page).toMatch(/You(&#39;|')re done for today\./);
    expect(page).toContain('1 things were handled in the last day.');
    // something marked urgent turns the line warm and says how many
    const src = randomUUID(); await s.o.actor.dal.insert('counterparties', { id: src, type: 'client', name: 'Acme', terms: {} });
    await s.o.actor.dal.insert('loop_alerts', { id: randomUUID(), loop: 'x', agent: 'sales', key: 'k', summary: 'A client is waiting', reason: 'Two days', source: `counterparty:${src}`, urgent: true });
    page = (await s.go('/inbox')).text;
    expect(page).toContain('1 need attention first.');
    expect(page).toMatch(/class="status hot"/);
  } finally { s.server.close(); }
});

test('away: a person hands their approvals to someone until a day; the delegate can then decide their clients\' quotes; it ends by itself, early on request, and the Settings page shows it', async () => {
  const s = await boot();
  try {
    const e1 = await addMember(s.db, s.o.actor, 'e1@x.test', 'employee'), e2 = await addMember(s.db, s.o.actor, 'e2@x.test', 'employee');
    const emp1 = await authenticate(s.db, e1.token), emp2 = await authenticate(s.db, e2.token);
    const c = await createClient(emp1, 'Acme', { email: 'a@acme.test' });
    const qid = randomUUID();
    await s.o.actor.dal.insert('quotes', { id: qid, client_id: c.clientId, items: [], margin: 0.2, status: 'pending_approval' });
    const wf = await createWorkflow(s.o.actor, 'Quotes');
    const apId = await createApproval(s.o.actor.dal, { workflowId: wf, step: 'quote', stepType: 'draft', createdBy: 'agent:sales', proposal: proposal('Quote Acme.', { source: { type: 'quote', ref: `quote:${qid}`, link: '/inbox' } }) });
    const ap = (await s.o.actor.dal.find<never>('approvals', { id: apId }))[0];
    expect(await canDecide(emp1, ap)).toBe(true);  // the person who handles the client
    expect(await canDecide(emp2, ap)).toBe(false); // someone else cannot
    const d = await delegate(emp1, emp2.profileId, new Date(Date.now() + 3 * 86_400_000));
    expect(await canDecide(emp2, ap)).toBe(true);  // while the first is away
    await revokeDelegation(emp1, d);
    expect(await canDecide(emp2, ap)).toBe(false);
    // the Settings page: set it, see it, end it
    const mine = s.session();
    await mine('/login', { email: 'e1@x.test', password: PW });
    let page = (await mine('/settings')).text;
    expect(page).toMatch(/I(&#39;|')m away/);
    const until = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await mine('/settings/away', { to: emp2.profileId, until })).res.status).toBe(303);
    page = (await mine('/settings')).text;
    expect(page).toContain('Your approvals go to');
    expect(await canDecide(emp2, ap)).toBe(true);
    expect((await mine('/settings/away/end', {})).res.status).toBe(303);
    expect(await canDecide(emp2, ap)).toBe(false);
    expect((await mine('/settings/away', { to: emp2.profileId, until: 'not a day' })).res.status).toBe(400);
  } finally { s.server.close(); }
});

test('one tap from the email approves the plain changes an employee may decide (no money, nothing sent, Jev sure); money stays in the app; an admin always opens the app', async () => {
  const s = await boot();
  try {
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await authenticate(s.db, e.token);
    const wf = await createWorkflow(s.o.actor, 'Check');
    await assign(s.o.actor, emp.profileId, 'workflow', wf); await assign(s.o.actor, emp.profileId, 'step_type', 'update_record');
    const plain = await createApproval(s.o.actor.dal, { workflowId: wf, step: 's1', stepType: 'update_record', createdBy: 'agent:sales', proposal: proposal('Plain change.') });
    const money = await createApproval(s.o.actor.dal, { workflowId: wf, step: 's2', stepType: 'update_record', createdBy: 'agent:sales', proposal: proposal('Price change.', { after: { value: 5, currency: 'USD' } }) });
    const lines = await digestFor(emp, 'https://app.example.test');
    const line = lines.find((l) => /1 routine change to approve/.test(l.text))!;
    expect(line).toMatchObject({ tap: true });
    expect(line.url).toMatch(/\/t\/[0-9a-f-]{36}\./);
    expect((await digestFor(s.o.actor, 'https://app.example.test')).filter((l) => l.url.includes('/t/'))).toEqual([]);
    expect(await useLink(s.db, line.url.split('/t/')[1])).toContain('routine changes');
    expect((await s.o.actor.dal.find<{ status: string }>('approvals', { id: plain }))[0].status).toBe('approved');
    expect((await s.o.actor.dal.find<{ status: string }>('approvals', { id: money }))[0].status).toBe('pending'); // money was never offered
    await expect(useLink(s.db, line.url.split('/t/')[1])).rejects.toThrow('not valid'); // once
  } finally { s.server.close(); }
});

test('Friday: the email carries the week in a line (counts only), even when nothing is waiting; other days send nothing', async () => {
  const s = await boot();
  try {
    const wf = await createWorkflow(s.o.actor, 'Check');
    await approve(s.o.actor, await createApproval(s.o.actor.dal, { workflowId: wf, step: 's1', stepType: 'update_record', createdBy: 'agent:sales', proposal: proposal('Plain change.') }));
    const fri = fridayFromNow(), thu = new Date(fri.getTime() - 86_400_000);
    const r = recorder();
    expect(await sendDigests(s.db, s.o.tenantId, r.sender, 'https://app.example.test', thu)).toBe(0);
    expect(await sendDigests(s.db, s.o.tenantId, r.sender, 'https://app.example.test', fri)).toBe(1);
    expect(r.sent[0].subject).toBe('Your week: what got done');
    expect(r.sent[0].text).toMatch(/Your week: 1 thing was handled/);
    expect(r.sent[0].text).not.toMatch(/Escal/i); // the product name is not cleared for outside text
  } finally { s.server.close(); }
});

// --- the first look, "my day", and the keyboard -----------------------------------------------------------------------------------------------------------

import { appendAudit } from '../audit/audit.ts';
import { foundSoFar } from '../web/inbox.ts';
import { PUSH_SCRIPT } from '../web/live.ts';

test('in the first days of mail an admin sees what has already been done for them; it stops once mail is older, and only admins see it', async () => {
  const s = await boot();
  try {
    expect((await s.go('/inbox')).text).not.toContain('Here is what I found');
    for (let i = 0; i < 3; i++) await appendAudit(s.o.actor.dal, { actor: 'system:mailbox', action: 'mailbox.message_ingested', entity: `mail:${i}`, after: {} });
    await appendAudit(s.o.actor.dal, { actor: 'system:mailbox', action: 'client.opened_from_email', entity: `counterparty:${randomUUID()}`, after: {} });
    const wf = await createWorkflow(s.o.actor, 'Price book agent');
    await createApproval(s.o.actor.dal, { workflowId: wf, step: 'price_book_update', stepType: 'update_record', createdBy: 'agent:admin', proposal: proposal('Add 2 prices from "x" to the price book?') });
    const page = (await s.go('/inbox')).text;
    expect(page).toContain('Here is what I found in your mail');
    expect(page).toContain('3 emails read, 1 clients opened, 1 price lists waiting for you.');
    expect(page).toContain('Start with the first card below.');
    expect(await foundSoFar(s.o.actor.dal, new Date(Date.now() + 10 * 86_400_000))).toBeNull(); // ten days on, the mail is no longer new
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    void e;
    const mine = s.session();
    await mine('/login', { email: 'e@x.test', password: PW });
    expect((await mine('/inbox')).text).not.toContain('Here is what I found');
  } finally { s.server.close(); }
});

test('an employee\'s Inbox is called My day, an admin\'s stays Inbox; with several cards there is a tip about J and K', async () => {
  const s = await boot();
  try {
    await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const mine = s.session();
    await mine('/login', { email: 'e@x.test', password: PW });
    expect((await mine('/inbox')).text).toContain('<h1>My day</h1>');
    expect((await s.go('/inbox')).text).toContain('<h1>Inbox</h1>');
    const wf = await createWorkflow(s.o.actor, 'Check');
    for (const n of [1, 2]) await createApproval(s.o.actor.dal, { workflowId: wf, step: `s${n}`, stepType: 'compare', createdBy: 'agent:sales', proposal: proposal(`Change ${n}.`, { confidence: { score: 0.5, reason: 'r' } }) });
    expect((await s.go('/inbox')).text).toContain('press J and K to move between cards');
  } finally { s.server.close(); }
});

test('J and K only move between cards: the script never clicks, submits or types, and ignores keys typed in a box', () => {
  const part = PUSH_SCRIPT.slice(PUSH_SCRIPT.indexOf("addEventListener('keydown'"), PUSH_SCRIPT.indexOf('const topicsOf'));
  expect(part).toContain("e.key==='j'");
  expect(part).toContain('INPUT|TEXTAREA|SELECT');
  expect(part).not.toMatch(/click\(|submit\(|requestSubmit|\.value\s*=/);
});
