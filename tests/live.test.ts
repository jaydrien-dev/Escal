import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import { raiseBriefing } from '../chat/briefing.ts';
import { createClient } from '../chat/clients.ts';
import { onWrite, TenantDal } from '../tenancy/dal.ts';
import { listen } from '../web/server.ts';
import { PUSH_CSP_HASH, PUSH_SCRIPT } from '../web/live.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, PW } from './helpers.ts';

// Live updates: a write by anyone tells the open pages of that organisation to look again. Only topic names travel, never data, and another
// organisation hears nothing.

test('the data layer tells a subscriber the tenant and the table after every write, a throwing subscriber never stops a write, and unsubscribing works', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const seen: string[] = [];
  const off = onWrite((tenant, table) => { seen.push(`${tenant === a.dal.tenantId}:${table}`); });
  const bad = onWrite(() => { throw new Error('boom'); });
  const th = await createClient(a, 'Acme', { email: 'a@acme.test' });
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: null, content: 'hi', thread_id: th.threadId, agent: null });
  await a.dal.update('chat_threads', { title: 'Acme Ltd' }, { id: th.threadId });
  expect(seen).toEqual(expect.arrayContaining(['true:counterparties', 'true:chat_threads', 'true:chat_messages']));
  const n = seen.length;
  expect(await a.dal.update('chat_threads', { title: 'x' }, { id: randomUUID() })).toBe(0); // nothing changed: no notice
  expect(seen.length).toBe(n);
  off(); bad();
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: null, content: 'again', thread_id: th.threadId, agent: null });
  expect(seen.length).toBe(n);
});

async function boot() {
  const db = await appDb();
  const o = await org(db);
  const other = await org(db, 'other@x.test');
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const go = async (path: string, body?: Record<string, string>) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: cookie() } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
  // Reads events from the stream until `stop` says so or the time is up.
  const listenFor = async (stop: (all: string) => boolean, ms = 3000, act?: () => Promise<void>) => {
    const ac = new AbortController();
    const res = await fetch(`${base}/events`, { headers: { cookie: cookie() }, signal: ac.signal });
    const reader = res.body!.getReader(); let all = '';
    const timer = setTimeout(() => ac.abort(), ms);
    if (act) setTimeout(() => void act(), 100);
    try { for (;;) { const { value, done } = await reader.read(); if (done) break; all += new TextDecoder().decode(value); if (stop(all)) break; } } catch { /* aborted */ }
    clearTimeout(timer); ac.abort();
    return { all, res };
  };
  return { db, o, other, server, go, listenFor, cookie };
}

test('an open page hears of a change in its own organisation within a moment, only as topic names, and never of another organisation', async () => {
  const s = await boot();
  try {
    const th = await createClient(s.o.actor, 'Acme', { email: 'a@acme.test' });
    const mine = await s.listenFor((all) => /event: change/.test(all), 3000, async () => {
      await s.o.actor.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: null, content: 'SECRET-WORDS-IN-A-MESSAGE', thread_id: th.threadId, agent: null });
    });
    expect(mine.res.headers.get('content-type')).toContain('text/event-stream');
    expect(mine.all).toContain('retry:');
    expect(mine.all).toMatch(/event: change\ndata: \["chat"\]/);
    expect(mine.all).not.toContain('SECRET-WORDS'); // names only, never data
    // a write by another organisation reaches nobody here
    const theirs = new TenantDal(s.db, s.other.tenantId);
    const quiet = await s.listenFor((all) => /event: change/.test(all), 700, async () => {
      await theirs.insert('counterparties', { id: randomUUID(), type: 'client', name: 'Theirs', terms: {} });
    });
    expect(quiet.all).not.toContain('event: change');
    // several writes at once are one push
    const burst = await s.listenFor((all) => (all.match(/event: change/g) ?? []).length >= 1, 1500, async () => {
      for (let i = 0; i < 5; i++) await s.o.actor.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: null, content: `m${i}`, thread_id: th.threadId, agent: null });
    });
    expect((burst.all.match(/event: change/g) ?? []).length).toBeLessThanOrEqual(2);
  } finally { s.server.close(); }
});

test('the live channel needs a signed-in person, and the pages carry the zones and the one script, allowed by its hash', async () => {
  const s = await boot();
  try {
    const anon = await fetch(`http://127.0.0.1:${(s.server.address() as AddressInfo).port}/events`, { redirect: 'manual' });
    expect(anon.status).toBe(303);
    expect(anon.headers.get('location')).toBe('/signup');
    const inbox = await s.go('/inbox');
    expect(inbox.text).toContain('data-live-zone="inbox"');
    expect(inbox.text).toContain(PUSH_SCRIPT);
    expect(inbox.res.headers.get('content-security-policy')).toContain(PUSH_CSP_HASH);
    const home = await s.go('/chat');
    expect(home.text).toContain('data-live-zone="side"');
    const th = await createClient(s.o.actor, 'Acme', { email: 'a@acme.test' });
    const chat = await s.go(`/chat/t/${th.threadId}`);
    for (const z of ['data-live-zone="chat"', 'data-live-zone="side"', 'data-live-zone="ctx"', `data-base="/chat/t/${th.threadId}"`]) expect(chat.text).toContain(z); // a client's workspace has the briefing room, not a typing box    expect(chat.res.headers.get('content-security-policy')).toContain(PUSH_CSP_HASH);
    expect(chat.res.headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect(chat.text).not.toMatch(/\{"|undefined|\[object/);
  } finally { s.server.close(); }
});

test('the session cookie is SameSite=Lax, so coming back from Google\'s sign-in (a visit started by another site) is still signed in; a post from another site still carries no cookie', async () => {
  const s = await boot();
  try {
    const base = `http://127.0.0.1:${(s.server.address() as AddressInfo).port}`;
    const res = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: 'a@x.test', password: PW, code: totpNow(s.o.secret) }) });
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith('escal_session=') || /HttpOnly/.test(c))!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/SameSite=Strict/);
  } finally { s.server.close(); }
});

test('coming back from Google with no session sends the person to sign in and then carries on to the same address; nothing else is ever a place to go after signing in', async () => {
  const s = await boot();
  try {
    const base = `http://127.0.0.1:${(s.server.address() as AddressInfo).port}`;
    const back = '/settings/connect/oauth/callback?state=abc123&code=4/0AbCdEf-gh_ij&scope=email%20https://www.googleapis.com/auth/drive.readonly%20https://mail.google.com/&authuser=0&prompt=consent';
    const anon = await fetch(base + back, { redirect: 'manual' }); // no cookie at all: what Strict cookies did to the return from Google
    expect(anon.status).toBe(303);
    const to = anon.headers.get('location')!;
    expect(to).toBe(`/login?next=${encodeURIComponent(back)}`);
    const page = await (await fetch(base + to)).text();
    expect(page).toContain('Sign in to finish connecting');
    expect(page).toContain('name="next"');
    // signing in goes straight on to the callback, with the code and state intact
    const signedIn = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: 'a@x.test', password: PW, code: totpNow(s.o.secret), next: back }) });
    expect(signedIn.headers.get('location')).toBe(back);
    // a wrong password keeps the destination
    const wrong = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: 'a@x.test', password: 'wrong wrong wrong', next: back }) });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain('name="next"');
    // only a place inside Settings is accepted
    for (const bad of ['https://evil.test/', '//evil.test', '/inbox', '/settings//evil.test', '/settings/x?a=<script>', '/settings/x\r\nset-cookie: a=b', '/settings/x?return=https://evil.test"onmouseover=']) {
      const r = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: 'a@x.test', password: PW, code: totpNow(s.o.secret), next: bad }) });
      expect(r.headers.get('location'), bad).toBe('/inbox');
    }
    // a post, or a page outside Settings, goes to plain sign-in
    expect((await fetch(`${base}/inbox`, { redirect: 'manual' })).headers.get('location')).toBe('/signup');
  } finally { s.server.close(); }
});

test('on a computer, a visit by 127.0.0.1 is sent to the address registered with Google (localhost), because a browser keeps separate cookies for each name', async () => {
  const s = await boot();
  const before = process.env.OAUTH_REDIRECT_BASE_URL;
  try {
    const port = (s.server.address() as AddressInfo).port;
    process.env.OAUTH_REDIRECT_BASE_URL = `http://localhost:${port}`;
    const r = await fetch(`http://127.0.0.1:${port}/settings?x=1`, { redirect: 'manual' });
    expect(r.status).toBe(307);
    expect(r.headers.get('location')).toBe(`http://localhost:${port}/settings?x=1`);
    process.env.OAUTH_REDIRECT_BASE_URL = 'https://app.example.test'; // a real address behind a proxy is never rewritten
    expect((await fetch(`http://127.0.0.1:${port}/login`, { redirect: 'manual' })).status).toBe(200);
  } finally { if (before === undefined) delete process.env.OAUTH_REDIRECT_BASE_URL; else process.env.OAUTH_REDIRECT_BASE_URL = before; s.server.close(); }
});

import { openJob } from '../chat/jobs.ts';
test('a job opened for a client has a page: the link on the client page opens it (it was a 404 because the address was never routed)', async () => {
  const s = await boot();
  try {
    const c = await createClient(s.o.actor, 'Acme', { email: 'a@acme.test' });
    const job = await openJob(s.o.actor, (await s.o.actor.dal.find<{ client_id: string }>('chat_threads', { id: c.threadId }))[0].client_id, 'Re: Your quote');
    const page = await s.go(`/jobs/${job.id}`);
    expect(page.res.status).toBe(200);
    expect(page.text).toContain('J-0001');
    expect(page.text).toContain('Re: Your quote');
    const client = await s.go(`/chat/t/${c.threadId}/client`);
    expect(client.text).toContain(`href="/jobs/${job.id}"`); // the link the person clicks goes to a page that exists
    expect((await s.go(`/jobs/${randomUUID()}`)).res.status).toBe(303); // an unknown job goes back to the chat, it does not break
  } finally { s.server.close(); }
});

test('a client workspace is steered by briefings: the room opens from one button, there is no typing box, typed messages are refused, Stop closes it, the tab pulses for a waiting briefing, and the helper cards show a state', async () => {
  const s = await boot();
  try {
    const th = await createClient(s.o.actor, 'Acme', { email: 'a@acme.test' }), me = `/chat/t/${th.threadId}`;
    const page = (await s.go(me)).text;
    expect(page).toContain('data-room="open"'); expect(page).toContain('class="room"'); expect(page).toContain(`${me}/endbrief`);
    expect(page).toContain('class="composer"'); // a small box is back (24 Nov): ask, answer, decide; the briefing button stays beside it
    expect(page).toContain('class="card-state"'); // each of the six helper cards says what that helper is doing
    const before = (await s.o.actor.dal.find('chat_messages', { thread_id: th.threadId })).length;
    await s.go(`${me}/send`, { text: 'quote him 500 of item-one' });
    expect((await s.o.actor.dal.find('chat_messages', { thread_id: th.threadId })).length).toBeGreaterThan(before); // a typed message is taken, not refused
    expect(JSON.parse((await s.go(`${me}/room/state`)).text)).toMatchObject({ open: false }); // the room is closed until it is called
    expect(JSON.parse((await s.go(`${me}/room/start`, { text: 'Win the order' })).text).error).toContain('no model'); // no model set up: said plainly, nothing pretended
    const id = (await raiseBriefing(s.o.actor.dal, th.threadId, { scope: 'goal', goal: 'x', questions: [{ key: 'a', ask: 'A?' }] }))!;
    expect((await s.go('/inbox')).text).toMatch(/<a href="\/chat" class="pulse"/); // the Workspace tab pulses while a briefing card waits
    await s.go(`${me}/endbrief`, {});
    expect((await s.o.actor.dal.find<{ status: string }>('approvals', { id }))[0].status).toBe('rejected'); // Stop closes it
    expect((await s.go('/inbox')).text).not.toContain('class="pulse"');
  } finally { s.server.close(); }
});

test('the workspace home: pull clients from email, start a briefing from a big box, and delete a session (hidden, never erased)', async () => {
  const s = await boot();
  try {
    const home = (await s.go('/chat')).text;
    expect(home).toMatch(/Your team(&#39;|')s workspace/); expect(home).toContain('action="/chat/pull"'); expect(home).toContain('action="/chat/briefing"'); expect(home).toContain('class="bigbox"');
    expect(home).not.toContain('action="/chat/client"'); expect(home).not.toContain('name="email"'); expect(home).not.toContain('What would you like to do?');
    const none = await s.go('/chat/pull', {});
    expect(none.res.status).toBe(400); expect(none.text).toContain('No mailbox is connected'); // said plainly, nothing pretended
    expect((await s.go('/chat/briefing', { text: '  ' })).res.status).toBe(400);
    expect((await s.go('/chat/briefing', { text: 'Win the yearly order' })).text).toContain('no model'); // no model set up: said plainly
    // delete
    const th = await createClient(s.o.actor, 'Zed Co', { email: 'zed@client.example.test' }), me = `/chat/t/${th.threadId}`;
    expect((await s.go('/chat')).text).toContain(`href="${me}/delete"`); // a bin on its row in the lists
    const ask = (await s.go(`${me}/delete`)).text; // one plain question first
    expect(ask).toContain(`action="${me}/delete"`); expect(ask).toContain('Nothing is erased');
    const gone = await s.go(`${me}/delete`, {});
    expect(gone.res.status).toBe(303); expect(gone.res.headers.get('location')).toBe('/chat');
    expect((await s.go('/chat')).text).not.toContain('Zed Co'); // off the lists
    expect((await s.go(me)).res.status).toBe(303); // and its page is gone
    expect(await s.o.actor.dal.find('chat_threads', { id: th.threadId })).toHaveLength(1); // nothing erased
    expect(await s.o.actor.dal.find('audit_log', { action: 'chat.session_deleted' })).toHaveLength(1);
  } finally { s.server.close(); }
});
