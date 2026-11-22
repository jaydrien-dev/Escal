import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import type { ModelTurn } from '../agents/llm.ts';
import { activityView, madeView, runsView, suggestions } from '../agents/history.ts';
import { addJob } from '../agents/overview.ts';
import { runQueued, type TeamDeps } from '../agents/team.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { ingest } from '../ingestion/ingest.ts';
import { inboxPage } from '../web/pages.ts';
import { ownerHtml, ownerView } from '../web/owner.ts';
import { searchAll } from '../web/search.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, disciplined, org, PW } from './helpers.ts';

// These tests cover the privacy layer, which is OFF by default (founder, 15 Nov 2026); they run with it switched on (PRIVACY_RULES=1).
beforeAll(() => { process.env.PRIVACY_RULES = '1'; }); afterAll(() => { delete process.env.PRIVACY_RULES; });

// The calm extras (founder, 15 Nov 2026): a thumbnail and one line of "what will happen" on a waiting item, a small + for suggested jobs, Activity / Made / Runs, one search box, a time range on the
// money numbers, two small icons at the top. Everything is read from records; nothing here decides or sends anything.
const C = { lang: 'en', path: '/' } as never;
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria: object }).criteria)[0], confidence: 0.9 } } }; } } });
const report = (summary: string): ModelTurn => disciplined({ content: '', toolCalls: [{ id: `c-${Math.random().toString(36).slice(2, 7)}`, name: 'report', args: { summary, evidence: [] } }] }, []);
async function setup() {
  const db = await appDb(), o = await org(db), admin = o.actor;
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  return { db, o, admin, employee: await authenticate(db, e.token) };
}
const alert = (id: string, summary: string, urgent = false) => ({ id, loop: 'unanswered_mail', agent: 'sales', key: `k:${id}`, summary, reason: 'Their last email is unanswered.', source: 'mailbox_message:1', urgent });

test('a waiting item has a small picture of its text and one line saying what Do it will do', () => {
  const html = inboxPage(C, [], undefined, { memory: [], offer: false, plan: [
    { approvalId: randomUUID(), threadId: randomUUID(), client: 'Ann Lee', summary: 'Quote for 500 of item-one', outward: true, preview: 'Quote\n500 x item-one @ 12.00' },
    { approvalId: randomUUID(), threadId: randomUUID(), client: 'Bo Tan', summary: 'Payment reminder', outward: false, preview: 'Reminder' }] });
  expect(html.match(/class="thumb"/g)).toHaveLength(2);
  expect(html).toContain('500 x item-one'); // the thumbnail is the preview itself, shrunk
  expect(html).toContain('Emails the client'); expect(html).toContain('Nothing is sent');
  expect(html).toContain('aria-hidden="true"'); // decorative: the words are beside it
});

test('suggested jobs come only from what the helpers\' own checks noticed, one tap queues one on the right helper, and one already on a list is not offered again', async () => {
  const s = await setup();
  expect(await suggestions(s.admin)).toEqual([]); // nothing noticed: nothing offered
  for (let i = 0; i < 5; i++) await s.admin.dal.insert('loop_alerts', alert(randomUUID(), `Client ${i} wrote and has had no reply`, i === 4));
  const list = await suggestions(s.admin);
  expect(list).toHaveLength(3); expect(list[0].urgent).toBe(true); expect(list[0].agent).toBe('sales');
  await addJob(s.admin, list[1].agent, list[1].goal);
  expect((await suggestions(s.admin)).map((x) => x.id)).not.toContain(list[1].id); // already on a list
  await s.admin.dal.update('loop_alerts', { status: 'dismissed' }, { id: list[0].id });
  expect((await suggestions(s.admin)).map((x) => x.id)).not.toContain(list[0].id);
});

test('Activity, Made and Runs read from the records; an employee sees that files exist but not their names', async () => {
  const s = await setup(), st = storage();
  await addJob(s.admin, 'research', 'Compare the two price lists');
  await runQueued(s.admin.dal, { st, jev, brain: async () => report('Compared them: the second is cheaper.') } as TeamDeps);
  const act = await activityView(s.admin);
  expect(act).toHaveLength(1); expect(act[0]).toMatchObject({ agent: 'research', status: 'done', goal: 'Compare the two price lists' }); expect(act[0].summary).toContain('second is cheaper');
  const doc = await ingest(s.admin, st, { filename: 'prices.csv', bytes: Buffer.from('item,price\na,1\n') });
  const thread = randomUUID();
  await s.admin.dal.insert('portal_runs', { id: randomUUID(), kind: 'computer', portal_id: null, goal: 'Add up the figures', requested_by: 'agent:admin', task_id: null, thread_id: thread, how: 'model' });
  const [run] = await s.admin.dal.find<{ id: string }>('portal_runs');
  await s.admin.dal.update('portal_runs', { status: 'done', document_ids: [doc.id], model_calls: 4, sandbox_seconds: 90, finished_at: new Date().toISOString() }, { id: run.id });
  expect(await runsView(s.admin)).toMatchObject([{ where: 'computer', status: 'done', minutes: 1.5, calls: 4, files: 1, thread }]);
  expect((await madeView(s.admin)).files.map((f) => f.name)).toEqual(['prices.csv']);
  expect(await madeView(s.employee)).toEqual({ files: [], hidden: 1 });
});

test('search finds clients, chats, jobs and filed things, and shows an employee only what the filing rules allow (no documents, no prices)', async () => {
  const s = await setup(), st = storage();
  await ingest(s.admin, st, { filename: 'secret-statement.csv', bytes: Buffer.from('a,b\n1,2\n') });
  await s.admin.dal.insert('counterparties', { id: randomUUID(), type: 'client', name: 'Zelda Quartz', email: 'zq@x.test' });
  await addJob(s.admin, 'research', 'Look into quartz suppliers');
  const admin = await searchAll(s.admin, 'quartz'), employee = await searchAll(s.employee, 'quartz');
  expect(admin.clients.map((c) => c.name)).toEqual(['Zelda Quartz']); expect(employee.clients.map((c) => c.name)).toEqual(['Zelda Quartz']);
  expect(admin.jobs).toHaveLength(1);
  expect((await searchAll(s.admin, 'secret-statement')).filed).toHaveLength(1);
  expect((await searchAll(s.employee, 'secret-statement')).filed).toEqual([]); // uploaded documents are for admins
  expect((await searchAll(s.admin, 'q')).clients).toEqual([]); // one letter searches nothing
});

test('the owner view takes a time range: a month by default, or 7, 30, 90 days or 12 months, with small chips', async () => {
  const s = await setup();
  const month = (await ownerView(s.admin))!, week = (await ownerView(s.admin, new Date(), '7d'))!, odd = (await ownerView(s.admin, new Date(), 'forever'))!;
  expect(month.profit.range).toBe('month'); expect(week.profit.range).toBe('7d'); expect(odd.profit.range).toBe('month'); // an unknown range is the default
  const html = ownerHtml(C, week);
  for (const r of ['7d', '30d', '90d', '12m']) expect(html).toContain(`href="/inbox?range=${r}"`);
  expect(html).toContain('aria-current="page">7 days'); expect(html).toContain('No quote was approved in that time');
  expect(ownerHtml(C, month)).toContain('No quote has been approved this month yet');
});

test('the pages: two small icons at the top, search, and Stop on a screen', async () => {
  const s = await setup();
  for (let i = 0; i < 2; i++) await s.admin.dal.insert('loop_alerts', alert(randomUUID(), `Client ${i} wrote and has had no reply`));
  const server = await listen(s.db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const had = process.env.SUPPORT_EMAIL; delete process.env.SUPPORT_EMAIL;
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    // The top: a search icon that opens a box, and a help icon only when an address is set.
    const home = (await go('/inbox')).text;
    expect(home).toContain('class="topsearch"'); expect(home).toContain('action="/search"'); expect(home).toContain('class="tool notif"'); expect(home).toContain('href="/settings" aria-label="User settings"'); expect(home).not.toContain('mailto:');
    process.env.SUPPORT_EMAIL = 'help@example.test';
    expect((await go('/inbox')).text).toContain('href="mailto:help@example.test"');
    expect((await go('/login')).text).not.toContain('class="tool'); // signed-out pages carry no tools
    // Search
    expect((await go('/search?q=zzzz')).text).toContain('Nothing found');
    expect((await go('/search?q=a')).text).toContain('at least two letters');
    // Stop on a screen that is not running: said plainly
    expect((await go(`/screens/${randomUUID()}/stop`, {})).res.status).toBe(409);
  } finally { if (had === undefined) delete process.env.SUPPORT_EMAIL; else process.env.SUPPORT_EMAIL = had; server.close(); }
});
