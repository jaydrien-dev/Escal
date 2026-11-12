import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { setAgentPaused } from '../agents/core.ts';
import { alertsFor, loopStates, registerLoop, resolveAlert, runLoops, setLoopOn, type Finding, type Loop } from '../agents/loops.ts';
import { MAX_NEW_ALERTS_PER_RUN, SNOOZE_DAYS } from '../config/asks.ts';
import { TenantDal } from '../tenancy/dal.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// The shared skeleton for the helpers' recurring checks: no real check exists yet, so these use stand-ins. What is proved is the pattern: a finding becomes
// one alert, once; quiet when there is nothing; a source is required; capped; switchable; off for a model loop until an admin says; paused with its helper;
// failures are written down; done and snooze work; another organisation sees nothing; and the Inbox shows the alert with two buttons.

let n = 0;
const stand = (over: Partial<Loop> & { found?: () => Finding[] } = {}): Loop => ({
  id: `t${++n}_check`, agent: 'admin', title: 'A test check', everyMinutes: 10, usesModel: false,
  look: async () => (over.found ? over.found() : [{ key: 'k1', summary: 'Something to look at', reason: 'It has been 6 days', source: 'counterparty:abc', link: '/inbox' }]), ...over,
});
const T0 = new Date('2026-11-12T09:00:00Z'), plus = (min: number) => new Date(T0.getTime() + min * 60_000);

test('a finding becomes one alert with its source; the same finding is not raised again while it is open; a quiet pass writes nothing', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const l = stand(); const off = registerLoop(l);
  try {
    expect(await runLoops(a.dal, null, T0)).toBe(1);
    const [row] = await alertsFor(a, T0);
    expect(row).toMatchObject({ loop: l.id, agent: 'admin', key: 'k1', source: 'counterparty:abc', status: 'open', lane: 'work' });
    expect((await a.dal.find('audit_log', { action: 'loop.raised' }))).toHaveLength(1);
    expect(await runLoops(a.dal, null, plus(5))).toBe(0); // not due yet
    expect(await runLoops(a.dal, null, plus(11))).toBe(0); // due, still open: not raised twice
    expect(await a.dal.find('loop_alerts')).toHaveLength(1);
  } finally { off(); }
  const quiet = stand({ found: () => [] }); const off2 = registerLoop(quiet);
  try { expect(await runLoops(a.dal, null, plus(30))).toBe(0); expect(await a.dal.find('loop_alerts', { loop: quiet.id })).toHaveLength(0); } finally { off2(); }
});

test('a finding with no source or no reason is dropped; one pass raises at most the cap and says so', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const bad = stand({ found: () => [{ key: 'x', summary: 's', reason: 'r', source: '' }, { key: 'y', summary: 's', reason: '', source: 'a:1' }, { key: 'z', summary: '', reason: 'r', source: 'a:1' }] });
  const many = stand({ found: () => Array.from({ length: MAX_NEW_ALERTS_PER_RUN + 5 }, (_, i) => ({ key: `k${i}`, summary: 's', reason: 'r', source: 'a:1' })) });
  const o1 = registerLoop(bad), o2 = registerLoop(many);
  try {
    await runLoops(a.dal, null, T0);
    expect(await a.dal.find('loop_alerts', { loop: bad.id })).toHaveLength(0);
    expect(await a.dal.find('loop_alerts', { loop: many.id })).toHaveLength(MAX_NEW_ALERTS_PER_RUN);
    expect(await a.dal.find('audit_log', { action: 'loop.capped' })).toHaveLength(1);
  } finally { o1(); o2(); }
});

test('done closes an alert (and can raise again after the loop\'s own wait); snooze hides it for a few days, then it is back; both are audited', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const l = stand({ repeatAfterDays: 7 }); const off = registerLoop(l);
  try {
    await runLoops(a.dal, null, T0);
    const [first] = await alertsFor(a, T0);
    await resolveAlert(a, first.id, 'snooze', T0);
    expect(await alertsFor(a, plus(60))).toHaveLength(0);
    expect(await alertsFor(a, new Date(T0.getTime() + (SNOOZE_DAYS + 0.1) * 86_400_000))).toHaveLength(1);
    await resolveAlert(a, first.id, 'done', plus(120));
    await expect(resolveAlert(a, first.id, 'done')).rejects.toThrow('not open');
    expect(await runLoops(a.dal, null, plus(200))).toBe(0); // done: not raised again at once
    expect(await runLoops(a.dal, null, new Date(T0.getTime() + 8 * 86_400_000))).toBe(1); // after the loop's wait, a fresh alert
    expect((await a.dal.find('audit_log', { action: 'loop.alert_done' })).length + (await a.dal.find('audit_log', { action: 'loop.alert_snoozed' })).length).toBe(2);
  } finally { off(); }
});

test('a loop that uses the model is off until an admin turns it on, writes down each run so a restart cannot repeat it', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const l = stand({ usesModel: true, everyMinutes: 60 }); const off = registerLoop(l);
  try {
    expect((await loopStates(a)).find((x) => x.id === l.id)!.on).toBe(false);
    expect(await runLoops(a.dal, null, T0)).toBe(0);
    const emp = await addMember(db, a, 'e@x.test', 'employee');
    await expect(setLoopOn(await authenticate(db, emp.token), l.id, true)).rejects.toThrow('admin only');
    await setLoopOn(a, l.id, true);
    expect(await runLoops(a.dal, null, T0)).toBe(1);
    expect(await a.dal.find('audit_log', { action: 'loop.ran', entity: `loop:${l.id}` })).toHaveLength(1);
    expect(await runLoops(a.dal, null, plus(30))).toBe(0); // written down: not again within its hour, restart or not
    expect((await a.dal.find('audit_log', { action: 'loop.switched' })).length).toBe(1);
  } finally { off(); }
});

test('a paused helper\'s loops do not run, a switched-off loop does not run, and a loop that throws is written down and does not stop the others', async () => {
  const db = await appDb(); const { actor: a } = await org(db);
  const paused = stand({ agent: 'sales' }), boom = stand({ look: async () => { throw new Error('the records could not be read'); } }), fine = stand();
  const offs = [registerLoop(paused), registerLoop(boom), registerLoop(fine)];
  try {
    await setAgentPaused(a, 'sales', true);
    expect(await runLoops(a.dal, null, T0)).toBe(1); // only `fine` raised
    expect(await a.dal.find('loop_alerts', { loop: paused.id })).toHaveLength(0);
    expect(await a.dal.find('audit_log', { action: 'loop.failed', entity: `loop:${boom.id}` })).toHaveLength(1);
    await setLoopOn(a, fine.id, false);
    await a.dal.update('loop_alerts', { status: 'done', resolved_at: T0.toISOString(), resolved_by: a.profileId }, { loop: fine.id });
    expect(await runLoops(a.dal, null, plus(60))).toBe(0);
  } finally { offs.forEach((o) => o()); }
});

test('another organisation sees none of this organisation\'s alerts', async () => {
  const db = await appDb(); const { actor: a } = await org(db); const other = await org(db, 'other@x.test');
  const l = stand(); const off = registerLoop(l);
  try {
    await runLoops(a.dal, null, T0);
    expect(await alertsFor(a, T0)).toHaveLength(1);
    expect(await alertsFor(other.actor, T0)).toHaveLength(0);
    expect(await new TenantDal(db, other.tenantId).find('loop_alerts')).toHaveLength(0);
  } finally { off(); }
});

test('the Inbox shows the alert in its lane with who raised it and why, Done removes it, and Settings lists the check with a switch', async () => {
  const db = await appDb(); const o = await org(db);
  const l = stand({ lane: undefined } as never); const off = registerLoop(l);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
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
    let page = (await go('/inbox')).text;
    expect(page).toContain('Something to look at');
    expect(page).toContain('It has been 6 days');
    expect(page).toContain('id="lane-work"');
    expect(page).toMatch(/<a href="#lane-work"[^>]*><b>1<\/b>/);
    const id = (await alertsFor(o.actor))[0].id;
    expect((await go(`/inbox/alert/${id}/done`, {})).res.status).toBe(303);
    page = (await go('/inbox')).text;
    expect(page).not.toContain('Something to look at');
    const biz = (await go('/business')).text;
    expect(biz).toContain('Automatic checks');
    expect(biz).toContain('A test check');
    expect((await go(`/business/loops/${l.id}/off`, {})).res.status).toBe(303);
    expect((await loopStates(o.actor)).find((x) => x.id === l.id)!.on).toBe(false);
  } finally { off(); server.close(); }
});
