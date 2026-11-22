import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { setAgentPaused } from '../agents/core.ts';
import { alertsFor, loopStates, NeedsPerson, registerLoop, resolveAlert, runLoops, setLoopOn, type AlertRow, type Finding, type Loop, type RunRow } from '../agents/loops.ts';
import { MAX_NEW_ALERTS_PER_RUN, SNOOZE_DAYS } from '../config/asks.ts';
import { TenantDal } from '../tenancy/dal.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// The loop engine follows CLAUDE.md's Loop Engineering Operating Rules. These tests use stand-in checks; the real ones are in standing.test.ts.
// 1 plan and state, 2 execute and observe (a read-only toolbox, proof read back), 3 maker-checker (a source must be a real record of this organisation),
// 4 circuit breakers (two failures stop it, NeedsPerson stops at once, nothing is tried a third time), 5 memory ("not useful" mutes for good).

let n = 0;
const T0 = new Date('2026-11-12T09:00:00Z'), plus = (min: number) => new Date(T0.getTime() + min * 60_000);
type Org = Awaited<ReturnType<typeof org>>['actor'];
const client = async (a: Org, name = 'Acme') => { const id = randomUUID(); await a.dal.insert('counterparties', { id, type: 'client', name, terms: {} }); return `counterparty:${id}`; };
const stand = (over: Partial<Loop> & { found?: () => Finding[] } = {}): Loop => ({
  id: `t${++n}_check`, agent: 'admin', title: 'A test check', goal: 'Test.', reads: [], everyMinutes: 10, usesModel: false,
  look: async () => (over.found ? over.found() : []), ...over,
});
const finding = (source: string, key = 'k1'): Finding => ({ key, summary: 'Something to look at', reason: 'It has been 6 days', source, link: '/inbox' });
const runs = (a: Org, id: string) => a.dal.find<RunRow>('loop_runs', { loop: id }).then((r) => r.sort((x, y) => Number(x.seq) - Number(y.seq)));
const withLoops = async (ls: Loop[], f: () => Promise<void>) => { const offs = ls.map(registerLoop); try { await f(); } finally { offs.forEach((o) => o()); } };

test('rule 1 and 2: a finding becomes one alert; the pass is written down step by step with proof read back; a quiet pass writes nothing; the same finding is not raised twice', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const src = await client(a);
  const l = stand({ found: () => [finding(src)] });
  await withLoops([l], async () => {
    expect(await runLoops(a.dal, null, T0)).toBe(1);
    const [row] = await alertsFor(a, T0);
    expect(row).toMatchObject({ loop: l.id, agent: 'admin', key: 'k1', source: src, status: 'open', lane: 'work' });
    const [run] = await runs(a, l.id);
    expect(run).toMatchObject({ status: 'done', found: 1, raised: 1, error: null });
    expect(run.steps.map((s) => s.name)).toEqual(['look', 'check', 'hand over', 'verify']);
    expect(run.steps.every((s) => s.ok)).toBe(true);
    expect(await runLoops(a.dal, null, plus(5))).toBe(0); // not due yet
    expect(await runLoops(a.dal, null, plus(11))).toBe(0); // due, still open: not raised twice
    expect(await a.dal.find('loop_alerts')).toHaveLength(1);
  });
  const quiet = stand({ found: () => [] });
  await withLoops([quiet], async () => { await runLoops(a.dal, null, plus(30)); expect(await runs(a, quiet.id)).toHaveLength(0); });
});

test('rule 3, the checker: a finding with no reason, no source, or a source that is not a real record of this organisation is rejected, and the run says so', async () => {
  const db = await appDb(); const { actor: a } = await org(db); const other = await org(db, 'other@x.test');
  const mine = await client(a), theirs = await client(other.actor, 'Theirs');
  const l = stand({ found: () => [
    finding(mine, 'good'), { ...finding(mine, 'noreason'), reason: '' }, { ...finding('', 'nosource') },
    finding(`counterparty:${randomUUID()}`, 'madeup'), finding(theirs, 'othertenant'), finding('memory_item:' + randomUUID(), 'wrongkind'), { ...finding(mine, 'badlink'), link: 'https://elsewhere.test' },
  ] });
  await withLoops([l], async () => {
    expect(await runLoops(a.dal, null, T0)).toBe(1);
    expect((await a.dal.find<AlertRow>('loop_alerts')).map((x) => x.key)).toEqual(['good']);
    const [run] = await runs(a, l.id);
    expect(run.steps.find((s) => s.name === 'check')).toMatchObject({ ok: false });
    expect(run.steps.find((s) => s.name === 'check')!.note).toContain('6 rejected');
  });
});

test('one pass raises at most the cap and says so', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const src = await client(a);
  const many = stand({ found: () => Array.from({ length: MAX_NEW_ALERTS_PER_RUN + 5 }, (_, i) => finding(src, `k${i}`)) });
  await withLoops([many], async () => {
    await runLoops(a.dal, null, T0);
    expect(await a.dal.find('loop_alerts', { loop: many.id })).toHaveLength(MAX_NEW_ALERTS_PER_RUN);
    expect(await a.dal.find('audit_log', { action: 'loop.capped' })).toHaveLength(1);
  });
});

test('rule 2, the toolbox: a check can read only the tables it declared, and none of memory, documents or anything else off the list', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  expect(() => registerLoop(stand({ reads: ['memory_items'] }))).toThrow('may not read memory_items');
  expect(() => registerLoop(stand({ reads: ['source_documents'] }))).toThrow('may not read');
  expect(() => registerLoop(stand({ reads: ['audit_log'] }))).toThrow('may not read');
  const sneaky = stand({ reads: ['counterparties'], look: async (s) => { await s.read('quotes'); return []; } });
  await withLoops([sneaky], async () => {
    await runLoops(a.dal, null, T0);
    expect((await runs(a, sneaky.id))[0]).toMatchObject({ status: 'failed' });
    expect((await runs(a, sneaky.id))[0].error).toContain('may not read quotes');
  });
  const fine = stand({ reads: ['counterparties'], look: async (s) => { expect(await s.read('counterparties')).toBeInstanceOf(Array); return []; } });
  await withLoops([fine], async () => { await runLoops(a.dal, null, T0); expect(await runs(a, fine.id)).toHaveLength(0); });
});

test('rule 4, circuit breaker: the first failure is tried once more, the second stops it and puts one urgent alert in front of a person, a stopped check is not run a third time, and an admin turning it back on clears the stop', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  let calls = 0;
  const l = stand({ look: async () => { calls++; throw new Error('the records could not be read'); } });
  await withLoops([l], async () => {
    await runLoops(a.dal, null, T0);
    expect(calls).toBe(1);
    expect((await runs(a, l.id)).map((r) => r.status)).toEqual(['failed']);
    expect(await alertsFor(a, T0)).toHaveLength(0);
    await runLoops(a.dal, null, plus(11));
    expect(calls).toBe(2);
    expect((await runs(a, l.id)).map((r) => r.status)).toEqual(['failed', 'stopped']);
    const [al] = await alertsFor(a, plus(11));
    expect(al).toMatchObject({ lane: 'decide', urgent: true, source: `loop:${l.id}` });
    expect(al.summary).toContain('stopped after failing 2 times');
    expect(al.reason).toContain('the records could not be read');
    await runLoops(a.dal, null, plus(60)); await runLoops(a.dal, null, plus(600));
    expect(calls).toBe(2); // never a third time
    expect((await loopStates(a)).find((x) => x.id === l.id)).toMatchObject({ stopped: true });
    await setLoopOn(a, l.id, true);
    expect((await loopStates(a)).find((x) => x.id === l.id)).toMatchObject({ stopped: false });
    await runLoops(a.dal, null, plus(700));
    expect(calls).toBe(3); // a person looked and said go
  });
});

test('rule 4, ask a person: a check that needs something it does not have stops at once, with the reason', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const l = stand({ look: async () => { throw new NeedsPerson('The mailbox password has expired.'); } });
  await withLoops([l], async () => {
    await runLoops(a.dal, null, T0);
    expect((await runs(a, l.id)).map((r) => r.status)).toEqual(['stopped']);
    const [al] = await alertsFor(a, T0);
    expect(al.summary).toContain('needs a person');
    expect(al.reason).toContain('The mailbox password has expired.');
  });
});

test('a failure, then a good pass, then a failure is not two in a row; and a pass that was cut off (a restart) counts as a failure', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  let fail = true;
  const l = stand({ look: async () => { if (fail) throw new Error('boom'); return []; } });
  await withLoops([l], async () => {
    await runLoops(a.dal, null, T0); // failed
    fail = false; await runLoops(a.dal, null, plus(11)); // good, and it is written down because it ends a failure
    fail = true; await runLoops(a.dal, null, plus(22)); // failed again, but not twice in a row
    expect((await runs(a, l.id)).map((r) => r.status)).toEqual(['failed', 'done', 'failed']);
  });
  const m = stand({ usesModel: true, everyMinutes: 30 });
  await withLoops([m], async () => {
    await setLoopOn(a, m.id, true);
    await a.dal.insert('loop_runs', { id: randomUUID(), loop: m.id, status: 'running', steps: [], found: 0, raised: 0, started_at: T0.toISOString() });
    await runLoops(a.dal, null, plus(90));
    const rs = await runs(a, m.id);
    expect(rs[0]).toMatchObject({ status: 'failed', error: 'interrupted' });
  });
});

test('rule 5, memory: done and snooze behave, "not useful" mutes that finding for good (even if the check asks to repeat), and the count shows', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const src = await client(a);
  const l = stand({ repeatAfterDays: 7, found: () => [finding(src, 'a'), finding(src, 'b')] });
  await withLoops([l], async () => {
    await runLoops(a.dal, null, T0);
    const rows = await alertsFor(a, T0), A = rows.find((x) => x.key === 'a')!, B = rows.find((x) => x.key === 'b')!;
    await resolveAlert(a, A.id, 'snooze', T0);
    expect((await alertsFor(a, plus(60))).map((x) => x.key)).toEqual(['b']);
    expect(await alertsFor(a, new Date(T0.getTime() + (SNOOZE_DAYS + 0.1) * 86_400_000))).toHaveLength(2);
    await resolveAlert(a, A.id, 'done', plus(120));
    await resolveAlert(a, B.id, 'dismiss', plus(120));
    await expect(resolveAlert(a, B.id, 'done')).rejects.toThrow('not open');
    expect(await runLoops(a.dal, null, plus(200))).toBe(0);
    expect(await runLoops(a.dal, null, new Date(T0.getTime() + 8 * 86_400_000))).toBe(1); // done + repeat: raised again; the muted one never
    expect((await a.dal.find<AlertRow>('loop_alerts')).filter((x) => x.key === 'b')).toHaveLength(1);
    expect((await loopStates(a)).find((x) => x.id === l.id)!.dismissed).toBe(1);
    expect((await a.dal.find('audit_log', { action: 'loop.alert_dismissed' }))).toHaveLength(1);
  });
});

test('a model check is off until an admin turns it on, is recorded before it starts so a restart cannot repeat it, and an employee cannot turn it on', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const l = stand({ usesModel: true, everyMinutes: 60, found: () => [] });
  await withLoops([l], async () => {
    expect((await loopStates(a)).find((x) => x.id === l.id)!.on).toBe(false);
    expect(await runLoops(a.dal, null, T0)).toBe(0);
    expect(await runs(a, l.id)).toHaveLength(0);
    const emp = await addMember(db, a, 'e@x.test', 'employee');
    await expect(setLoopOn(await authenticate(db, emp.token), l.id, true)).rejects.toThrow('admin only');
    await setLoopOn(a, l.id, true);
    await runLoops(a.dal, null, T0);
    expect(await runs(a, l.id)).toHaveLength(1); // recorded even though it found nothing: its spend is visible
    await runLoops(a.dal, null, plus(30));
    expect(await runs(a, l.id)).toHaveLength(1); // not again within its hour
  });
});

test('a paused helper\'s checks do not run, a switched-off check does not run, a failing check does not stop the others, and another organisation sees none of it', async () => {
  const db = await appDb(); const { actor: a } = await org(db); const other = await org(db, 'other@x.test');
  const src = await client(a);
  const paused = stand({ agent: 'sales', found: () => [finding(src)] }), boom = stand({ look: async () => { throw new Error('boom'); } }), fine = stand({ found: () => [finding(src)] });
  await withLoops([paused, boom, fine], async () => {
    await setAgentPaused(a, 'sales', true);
    expect(await runLoops(a.dal, null, T0)).toBe(1);
    expect(await a.dal.find('loop_alerts', { loop: paused.id })).toHaveLength(0);
    expect((await runs(a, boom.id))[0].status).toBe('failed');
    expect(await alertsFor(other.actor, T0)).toHaveLength(0);
    expect(await new TenantDal(db, other.tenantId).find('loop_alerts')).toHaveLength(0);
    expect(await new TenantDal(db, other.tenantId).find('loop_runs')).toHaveLength(0);
    await setLoopOn(a, fine.id, false);
    await a.dal.update('loop_alerts', { status: 'done', resolved_at: T0.toISOString(), resolved_by: a.profileId }, { loop: fine.id });
    expect(await runLoops(a.dal, null, plus(60))).toBe(0);
  });
});

test('the Inbox shows the alert with who raised it and why; Done, Remind me and Not useful work; Settings shows each helper\'s checks, what they read and what no check can do', async () => {
  const db = await appDb(); const o = await org(db);
  const src = await client(o.actor);
  const l = stand({ title: 'A visible check', goal: 'Show up.', reads: ['counterparties'], found: () => [finding(src, 'one'), finding(src, 'two'), finding(src, 'three')] });
  const off = registerLoop(l);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
    await runLoops(o.actor.dal, null);
    const page = (await go('/inbox')).text;
    expect(page).toContain('Something to look at');
    expect(page).toContain('It has been 6 days');
    expect(page).toContain('id="lane-work"');
    expect(page).toMatch(/<a href="#lane-work"[^>]*><b>3<\/b>/);
    expect(page).toContain('Not useful');
    const [x, y, z] = await alertsFor(o.actor);
    expect((await go(`/inbox/alert/${x.id}/done`, {})).res.status).toBe(303);
    expect((await go(`/inbox/alert/${y.id}/snooze`, {})).res.status).toBe(303);
    expect((await go(`/inbox/alert/${z.id}/dismiss`, {})).res.status).toBe(303);
    expect((await go('/inbox')).text).not.toContain('Something to look at');
    expect((await go(`/inbox/alert/${z.id}/dismiss`, {})).res.status).toBe(400); // already closed: a plain message, not a crash
    const { setLoopOn } = await import('../agents/loops.ts'); // there is no Helpers page any more: a check is switched off in code or by an admin tool
    await setLoopOn(o.actor, l.id, false);
    expect((await loopStates(o.actor)).find((q) => q.id === l.id)!.on).toBe(false);
  } finally { off(); server.close(); }
});

test('a repeat is not a new alert: a done alert that is due again is reopened and brought to the top, an open one is left alone, and a woken snooze rises too', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const src = await client(a);
  const l = stand({ repeatAfterDays: 7, everyMinutes: 1, found: () => [finding(src, 'a'), finding(src, 'b')] });
  await withLoops([l], async () => {
    await runLoops(a.dal, null, T0);
    const first = await alertsFor(a, T0);
    const A = first.find((x) => x.key === 'a')!, B = first.find((x) => x.key === 'b')!;
    // the same finding on every later pass while it is open changes nothing: no new alert, no reshuffle
    expect(await runLoops(a.dal, null, plus(10))).toBe(0);
    expect((await a.dal.find<AlertRow>('loop_alerts')).filter((x) => x.loop === l.id)).toHaveLength(2);
    expect((await alertsFor(a, plus(11))).map((x) => x.id).sort()).toEqual([A.id, B.id].sort());

    // done, and later due again: the ORIGINAL comes back, with the newest time, and no second row is made
    await resolveAlert(a, A.id, 'done', plus(20));
    expect((await alertsFor(a, plus(30))).map((x) => x.key)).toEqual(['b']);
    const again = new Date(Math.max(T0.getTime(), Date.now()) + 8 * 86_400_000); // after the real clock, which stamps raised_at
    expect(await runLoops(a.dal, null, again)).toBe(1);
    const all = (await a.dal.find<AlertRow>('loop_alerts')).filter((x) => x.loop === l.id);
    expect(all).toHaveLength(2); // still two rows
    const back = all.find((x) => x.id === A.id)!;
    expect(back).toMatchObject({ status: 'open', resolved_at: null, times: 2 });
    expect((await alertsFor(a, again)).map((x) => x.key)).toEqual(['a', 'b']); // the one that came up again is first
    expect((await a.dal.find<{ after: { again?: boolean } }>('audit_log', { action: 'loop.raised' })).filter((e) => e.after?.again)).toHaveLength(1);

    // a snooze that ends puts the alert back at the top too
    await resolveAlert(a, B.id, 'snooze', again);
    const woke = new Date(again.getTime() + (SNOOZE_DAYS + 0.5) * 86_400_000);
    expect((await alertsFor(a, woke)).map((x) => x.key)).toEqual(['b', 'a']);
  });
});

test('an event-triggered alert that comes again while open is brought to the top with fresh words, not made twice', async () => {
  const { raiseAlert } = await import('../agents/loops.ts');
  const db = await appDb(); const { actor: a } = await org(db);
  const s1 = await client(a, 'One'), s2 = await client(a, 'Two');
  const who = { id: 'mail_event', agent: 'admin' as const };
  const id1 = await raiseAlert(a.dal, who, { ...finding(s1, 'x'), summary: 'One wrote' });
  const id2 = await raiseAlert(a.dal, who, { ...finding(s2, 'y'), summary: 'Two wrote' });
  expect(id1 && id2).toBeTruthy();
  expect((await alertsFor(a)).map((x) => x.key)).toEqual(['y', 'x']); // newest first
  expect(await raiseAlert(a.dal, who, { ...finding(s1, 'x'), summary: 'One wrote again' })).toBeNull(); // nothing new is made
  const rows = await alertsFor(a);
  expect(rows).toHaveLength(2);
  expect(rows.map((x) => x.key)).toEqual(['x', 'y']); // the original rose to the top
  expect(rows[0]).toMatchObject({ id: id1, summary: 'One wrote again', times: 2 });
});
