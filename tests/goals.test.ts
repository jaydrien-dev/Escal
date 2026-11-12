import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { setAllPaused } from '../agents/core.ts';
import { alertsFor } from '../agents/loops.ts';
import { createClient } from '../chat/clients.ts';
import { addGoal, goalLabel, goalStatuses, removeGoal, sweepGoals } from '../chat/goals.ts';
import { moveClient } from '../chat/jobs.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// Goals: targets an admin sets, measured from the records by plain code; a goal that slips raises one alert a week; a goal never acts. No target has a default.

const later = (days: number) => new Date(Date.now() + days * 86_400_000);
async function setup() { const db = await appDb(); const o = await org(db); return { db, o, a: o.actor }; }
const mail = (a: Awaited<ReturnType<typeof setup>>['a'], threadId: string, text = 'New email from Ann <ann@client.example.test>\nSubject: Hi\n\nHello') => a.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: null, content: text, thread_id: threadId, agent: null });

test('adding a goal: admin only, a number above zero, one of each kind, and a margin is typed as a percent', async () => {
  const s = await setup();
  const emp = await authenticate(s.db, (await addMember(s.db, s.a, 'e@x.test', 'employee')).token);
  await expect(addGoal(emp, 'reply_within_days', 2)).rejects.toThrow('admin only');
  await expect(addGoal(s.a, 'nonsense', 2)).rejects.toThrow('Choose a goal');
  for (const bad of [0, -1, Number.NaN, 400]) await expect(addGoal(s.a, 'reply_within_days', bad), String(bad)).rejects.toThrow();
  await addGoal(s.a, 'min_margin', 12);
  await expect(addGoal(s.a, 'min_margin', 15)).rejects.toThrow('already a goal like that');
  const [g] = await goalStatuses(s.a);
  expect(g.target).toBeCloseTo(0.12);
  expect(goalLabel(g.goal.kind, g.target)).toBe('No open quote below a 12% margin');
  await removeGoal(s.a, g.goal.id);
  expect(await goalStatuses(s.a)).toHaveLength(0);
  expect(await s.a.dal.find('audit_log', { action: 'goal.added' })).toHaveLength(1);
  await expect(removeGoal(s.a, g.goal.id)).rejects.toThrow('does not exist');
});

test('reply goal: a client whose last word is their own email, unanswered for more than N business days, is over the line; an answered one and an early one are not', async () => {
  const s = await setup();
  const ann = await createClient(s.a, 'Ann Lee', { email: 'ann@client.example.test' }), bob = await createClient(s.a, 'Bob Tan', { email: 'bob@client.example.test' });
  await mail(s.a, ann.threadId); await mail(s.a, bob.threadId);
  await s.a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: 'We will check.', thread_id: bob.threadId, agent: 'sales' });
  await addGoal(s.a, 'reply_within_days', 2);
  expect((await goalStatuses(s.a, new Date()))[0]).toMatchObject({ ok: true, offenders: [] });
  const late = (await goalStatuses(s.a, later(10)))[0];
  expect(late.ok).toBe(false);
  expect(late.offenders).toEqual(['Ann Lee']);
});

test('quote goal: a new client at the first stage with no quote for more than N days is over the line; a quoted client is not', async () => {
  const s = await setup();
  await createClient(s.a, 'Ann Lee', { email: 'ann@client.example.test' });
  const bob = await createClient(s.a, 'Bob Tan', { email: 'bob@client.example.test' });
  await s.a.dal.insert('quotes', { id: randomUUID(), client_id: bob.clientId, items: [], margin: 0.2, status: 'approved' });
  await addGoal(s.a, 'quote_within_days', 2);
  expect((await goalStatuses(s.a, new Date()))[0].ok).toBe(true);
  expect((await goalStatuses(s.a, later(5)))[0].offenders).toEqual(['Ann Lee']);
});

test('margin goal: an open quote under the target is over the line, with its margin; a healthy one and a rejected one are not', async () => {
  const s = await setup();
  const c = await createClient(s.a, 'Ann Lee', { email: 'ann@client.example.test' });
  await s.a.dal.insert('quotes', { id: randomUUID(), client_id: c.clientId, items: [], margin: 0.08, status: 'pending_approval' });
  await s.a.dal.insert('quotes', { id: randomUUID(), client_id: c.clientId, items: [], margin: 0.2, status: 'approved' });
  await s.a.dal.insert('quotes', { id: randomUUID(), client_id: c.clientId, items: [], margin: 0.01, status: 'rejected' });
  await addGoal(s.a, 'min_margin', 12);
  expect((await goalStatuses(s.a))[0].offenders).toEqual(['Ann Lee (8.0%)']);
});

test('collection goal: a client confirmed more than N days ago who is not Paid is over the line; Paid clients are not', async () => {
  const s = await setup();
  const ann = await createClient(s.a, 'Ann Lee', { email: 'ann@client.example.test' }), bob = await createClient(s.a, 'Bob Tan', { email: 'bob@client.example.test' });
  await moveClient(s.a, ann.clientId, 'Confirmed'); await moveClient(s.a, bob.clientId, 'Confirmed'); await moveClient(s.a, bob.clientId, 'Paid');
  await addGoal(s.a, 'collect_within_days', 10);
  expect((await goalStatuses(s.a, new Date()))[0].ok).toBe(true);
  expect((await goalStatuses(s.a, later(15)))[0].offenders).toEqual(['Ann Lee']);
});

test('a goal that slips raises one alert a week naming who is over the line; nothing when it is on track, nothing while paused, and the goal itself changes nothing', async () => {
  const s = await setup();
  const ann = await createClient(s.a, 'Ann Lee', { email: 'ann@client.example.test' });
  await mail(s.a, ann.threadId);
  await addGoal(s.a, 'reply_within_days', 2);
  expect(await sweepGoals(s.a.dal, new Date())).toBe(0);
  const wk = later(10);
  await setAllPaused(s.a, true);
  expect(await sweepGoals(s.a.dal, wk)).toBe(0);
  await setAllPaused(s.a, false);
  expect(await sweepGoals(s.a.dal, wk)).toBe(1);
  const [al] = (await alertsFor(s.a, wk)).filter((x) => x.loop === 'goals');
  expect(al.summary).toBe('Goal off track: Reply to every client email within 2 business days');
  expect(al.reason).toContain('1 is over the line: Ann Lee.');
  expect(al.source).toMatch(/^goal:/);
  expect(await sweepGoals(s.a.dal, new Date(wk.getTime() + 3_700_000))).toBe(0); // the same week: not again
  expect(await s.a.dal.find('approvals')).toHaveLength(0); // it pointed at the work and did none of it
});

test('Settings lists the goals with who is over the line and lets an admin add and remove them; the Inbox line says how many are on track', async () => {
  const s = await setup();
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(s.db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    expect((await go('/settings')).text).toContain('No goals yet.');
    expect((await go('/settings/goals/add', { kind: 'min_margin', n: '12' })).res.status).toBe(303);
    const c = await createClient(s.a, 'Ann Lee', { email: 'ann@client.example.test' });
    await s.a.dal.insert('quotes', { id: randomUUID(), client_id: c.clientId, items: [], margin: 0.05, status: 'pending_approval' });
    await go('/settings/goals/add', { kind: 'reply_within_days', n: '2' });
    const page = (await go('/settings')).text;
    expect(page).toContain('No open quote below a 12% margin');
    expect(page).toContain('1 over the line');
    expect(page).toContain('Ann Lee (5.0%)');
    await go('/createit'); // a stray visit changes nothing
    const wf = (await s.a.dal.find<{ id: string; kind: string }>('goals')).filter((g) => g.kind === 'min_margin');
    expect((await go('/inbox')).text).toContain('Goals: 1 of 2 on track');
    expect((await go(`/settings/goals/${wf[0].id}/remove`, {})).res.status).toBe(303);
    expect((await go('/inbox')).text).toContain('Goals: 1 of 1 on track');
  } finally { server.close(); }
});
