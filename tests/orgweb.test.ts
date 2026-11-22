import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { orgState } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

// A browser's cookie jar, one per person.
function browser(base: string) {
  const jar: Record<string, string> = {};
  const go = async (path: string, body?: Record<string, string>) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body ? new URLSearchParams(body) : undefined, headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text(), at: res.headers.get('location') };
  };
  return { go, jar };
}
async function boot() {
  const db = await appDb(), o = await org(db), st = storage();
  const server = await listen(db, st, 0, { jev: { threshold: 0.7, client: { call: async () => { throw new Error('no jev'); } } } } as never);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { db, o, server, base, newBrowser: () => browser(base) };
}

test('no account goes to sign-up; an ended session goes to sign-in; sign-up with an email lands in the platform and says you are not in an organisation yet', async () => {
  const s = await boot();
  try {
    const b = s.newBrowser();
    expect((await b.go('/chat')).at).toBe('/signup');
    expect((await b.go('/')).at).toBe('/signup');
    const form = (await b.go('/signup')).text;
    expect(form).toContain('Create your account'); expect(form).toContain('Continue with Google'); expect(form).toContain('coming soon'); expect(form).toContain('href="/login"');
    // a bad password says why and keeps what was typed
    const bad = await b.go('/signup', { name: 'Sam', email: 'sam@x.test', password: 'short', consent: 'yes' });
    expect(bad.res.status).toBe(400); expect(bad.text).toContain('at least 10'); expect(bad.text).toContain('value="sam@x.test"');
    const ok = await b.go('/signup', { name: 'Sam', email: 'sam@x.test', password: PW, consent: 'yes' });
    expect(ok.at).toBe('/inbox');
    expect((await b.go('/chat')).res.status).toBe(200);
    const page = (await b.go('/organisation')).text;
    expect(page).toContain('You are not in an organisation.'); expect(page).toContain('href="/organisation?do=create"'); expect(page).toContain('href="/organisation?do=join"');
    expect(page).not.toContain('Send request'); expect(page).not.toContain('Organisation name'); // two buttons first, no forms yet
    expect((await b.go('/organisation?do=join')).text).toContain('Send request');
    expect((await b.go('/organisation?do=create')).text).toContain('Organisation name');
    expect(page).toContain('href="/organisation" aria-current="page"'); // the tab
    // an expired session (a cookie that no longer works) goes to sign-in, not sign-up
    const stale = s.newBrowser(); stale.jar.escal_session = 'x.y';
    expect((await stale.go('/chat')).at).toBe('/login');
    expect((await stale.go('/login')).text).toContain('href="/signup"');
  } finally { s.server.close(); }
});

test('creating an organisation: details, then "[name] is created!" with an invite link and an 8-character code; the creator is its admin', async () => {
  const s = await boot();
  try {
    const b = s.newBrowser();
    await b.go('/signup', { name: 'Sam', email: 'sam@x.test', password: PW, consent: 'yes' });
    const bad = await b.go('/organisation/create', { name: ' ' });
    expect(bad.res.status).toBe(400); expect(bad.text).toContain('Give the organisation a name'); expect(bad.text).toContain('Organisation name'); // the form stays open, on this page
    const made = await b.go('/organisation/create', { name: 'Acme Trading', country: 'Malaysia', about: 'We sell goods.' });
    expect(made.at).toBe('/organisation?created=1');
    const page = (await b.go(made.at!)).text;
    expect(page).toContain('Acme Trading is created!');
    const code = page.match(/class="joincode">([A-Za-z0-9]{8})</)![1];
    expect(code).toMatch(/[A-Z]/); expect(code).toMatch(/[a-z]/); expect(code).toMatch(/[0-9]/);
    expect(page).toContain(`/organisation?code=${code}`); // the invite link
    const own = (await b.go('/organisation')).text;
    expect(own).toContain('Members'); expect(own).toContain('(you)'); expect(own).toContain('Admin'); expect(own).toContain('Online now');
    expect(own.indexOf('Invite people')).toBeLessThan(own.indexOf('Members')); // the invite box is first, the people below it
    expect(own.indexOf('Members')).toBeLessThan(own.indexOf('Leave organisation')); // and the red leave button is last
    expect(own).toMatch(/class="btn leave" href="\/organisation\?do=leave"/);
    expect((await b.go('/organisation/create', { name: 'Again' })).text).toContain('already in an organisation');
  } finally { s.server.close(); }
});

test('joining: the invite link signs a newcomer up first, the code is sent as a request, "Sent!", the admin sees it in the bell, accepts, and the newcomer is in', async () => {
  const s = await boot();
  try {
    const code = (await orgState(s.o.actor)).code!;
    const sam = s.newBrowser();
    // the invite link, with no account yet, goes through sign-up and comes back with the code filled in
    const link = await sam.go(`/organisation?code=${code}`);
    expect(link.at).toBe(`/signup?next=${encodeURIComponent(`/organisation?code=${code}`)}`);
    expect((await sam.go(link.at!)).text).toContain(`name="next" value="/organisation?code=${code}"`);
    const up = await sam.go('/signup', { name: 'Sam', email: 'sam@x.test', password: PW, consent: 'yes', next: `/organisation?code=${code}` });
    expect(up.at).toBe(`/organisation?code=${code}`);
    expect((await sam.go(up.at!)).text).toContain(`value="${code}"`);

    expect((await sam.go('/organisation/join', { code: 'Wrong123' })).text).toContain('does not match');
    expect((await sam.go('/organisation/join', { code })).at).toBe('/organisation?sent=1');
    const sent = (await sam.go('/organisation')).text;
    expect(sent).toContain('Sent!'); expect(sent).toContain('Waiting for an admin to accept.'); expect(sent).not.toContain('Send request');

    // the admin: one notification, in the "decide" colour, with Accept and Not now
    const admin = s.newBrowser();
    await admin.go('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    const bell = (await admin.go('/helpers')).text;
    expect(bell).toContain('Join request'); expect(bell).toContain('Sam wants to join.'); expect(bell).toMatch(/class="nrow cat-decide unread"/);
    const id = bell.match(/\/organisation\/requests\/([0-9a-f-]{36})\/approve/)![1];
    const done = await admin.go(`/organisation/requests/${id}/approve?back=%2Fhelpers`, {});
    expect(done.at).toBe('/helpers');
    expect((await admin.go('/helpers')).text).not.toContain('Sam wants to join.');

    // the newcomer's old session has ended; signing in again leads into the organisation, as an employee
    expect((await sam.go('/chat')).at).toBe('/login');
    await sam.go('/login', { email: 'sam@x.test', password: PW });
    const inside = (await sam.go('/organisation')).text;
    expect(inside).toContain('<h1>Org</h1>'); expect(inside).not.toContain('Join code'); expect(inside).not.toContain('Invite people'); // the code is for admins
    expect(inside).toContain('Sam'); expect(inside).toContain('(you)'); expect(inside).toContain('>Member<'); expect(inside).toContain('>Admin<'); expect(inside).toContain('2 in all, 1 admin'); expect(inside).not.toContain('a@x.test'); // emails are for admins
    const boss = (await admin.go('/organisation')).text;
    expect(boss).toContain('a@x.test'); expect(boss).toContain('sam@x.test'); expect(boss).toContain('Online now');
  } finally { s.server.close(); }
});

test('a sent request can be cancelled from the page; an admin can make a new code and the old one stops working', async () => {
  const s = await boot();
  try {
    const old = (await orgState(s.o.actor)).code!;
    const sam = s.newBrowser();
    await sam.go('/signup', { name: 'Sam', email: 'sam@x.test', password: PW, consent: 'yes' });
    await sam.go('/organisation/join', { code: old });
    expect((await sam.go('/organisation')).text).toContain('Cancel request');
    expect((await sam.go('/organisation/cancel', {})).at).toBe('/organisation?ok=cancelled');
    const after = (await sam.go('/organisation?ok=cancelled')).text;
    expect(after).toContain('Request cancelled.'); expect(after).toContain('href="/organisation?do=join"'); expect(after).not.toContain('not accepted');
    expect((await s.o.actor.dal.find<{ status: string }>('join_requests'))[0].status).toBe('cancelled');
    expect((await sam.go('/organisation/cancel', {})).text).toContain('no request to cancel');

    const admin = s.newBrowser();
    await admin.go('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    expect((await admin.go('/organisation')).text).toContain('Make a new code');
    expect((await admin.go('/organisation/code', {})).at).toBe('/organisation?ok=code');
    const fresh = (await orgState(s.o.actor)).code!;
    expect(fresh).not.toBe(old); expect(fresh).toMatch(/^[A-Za-z0-9]{8}$/);
    expect((await admin.go('/organisation')).text).toContain(fresh);
    expect((await sam.go('/organisation/join', { code: old })).text).toContain('does not match'); // the old code is dead
    await sam.go('/organisation/join', { code: fresh });
    expect((await sam.go('/organisation')).text).toContain('Sent!');
    expect((await sam.go('/organisation/code', {})).text).not.toContain('New code made'); // a member of nothing cannot make codes
  } finally { s.server.close(); }
});

test('leaving: a confirm step on the same page, then a space of your own again with the same sign-in; the last admin cannot leave', async () => {
  const s = await boot();
  try {
    const code = (await orgState(s.o.actor)).code!;
    const sam = s.newBrowser();
    await sam.go('/signup', { name: 'Sam', email: 'sam@x.test', password: PW, consent: 'yes' });
    await sam.go('/organisation/join', { code });
    const admin = s.newBrowser();
    await admin.go('/login', { email: 'a@x.test', password: PW, code: totpNow(s.o.secret) });
    const id = (await admin.go('/helpers')).text.match(/\/organisation\/requests\/([0-9a-f-]{36})\/approve/)![1];
    await admin.go(`/organisation/requests/${id}/approve`, {});
    await sam.go('/login', { email: 'sam@x.test', password: PW });

    const ask = (await sam.go('/organisation?do=leave')).text;
    expect(ask).toContain('Leave Org?'); expect(ask).toContain('action="/organisation/leave"');
    expect((await admin.go('/organisation/leave', {})).text).toContain('only admin'); // the last admin
    const left = await sam.go('/organisation/leave', {});
    expect(left.at).toBe('/organisation?ok=left');
    const after = (await sam.go(left.at!)).text;
    expect(after).toContain('You left the organisation.'); expect(after).toContain('You are not in an organisation.');
    // the same email and password open the new space; the organisation no longer lists Sam
    const again = s.newBrowser(); await again.go('/login', { email: 'sam@x.test', password: PW });
    expect((await again.go('/organisation')).text).toContain('You are not in an organisation.');
    expect((await admin.go('/organisation')).text).not.toContain('sam@x.test');
    expect((await orgState(s.o.actor)).inOrg).toBe(true);
  } finally { s.server.close(); }
});

test('a member cannot decide join requests, and an admin without two-step sign-in is told why', async () => {
  const s = await boot();
  try {
    const code = (await orgState(s.o.actor)).code!;
    const sam = s.newBrowser();
    await sam.go('/signup', { name: 'Sam', email: 'sam@x.test', password: PW, consent: 'yes' });
    await sam.go('/organisation/join', { code });
    const [req] = await s.o.actor.dal.find<{ id: string }>('join_requests');
    // Sam is only the admin of a space of their own, and has no two-step sign-in: told why in plain words, nothing is decided
    expect((await sam.go(`/organisation/requests/${req.id}/approve`, {})).text).toContain('Turn on two-step sign-in in Settings first');
    expect((await s.o.actor.dal.find<{ status: string }>('join_requests'))[0].status).toBe('pending');
  } finally { s.server.close(); }
});
