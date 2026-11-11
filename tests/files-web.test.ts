import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import type { Jev } from '../decisions/jev.ts';
import { open } from '../integrations/integrations.ts';
import { putCredentials } from '../integrations/secrets.ts';
import { listen } from '../web/server.ts';
import { fixtureAssist, storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

const KEYS = { CREDENTIAL_KEY: 'ab'.repeat(32), NET_MODE: 'offline', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', OAUTH_REDIRECT_BASE_URL: 'https://app.example.test' };
const saved: Record<string, string | undefined> = {};
beforeAll(() => { for (const [k, v] of Object.entries(KEYS)) { saved[k] = process.env[k]; process.env[k] = v; } });
afterAll(() => { for (const k of Object.keys(KEYS)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

test('Settings: files and calendar section connects, shows what is picked, reads, and revokes, with no token shown', async () => {
  const db = await appDb();
  const o = await org(db);
  const jev: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('down'); } } };
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => '' }, assist: fixtureAssist(o.actor) });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, body?: Record<string, string>) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  try {
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
    let page = (await go('/settings')).text;
    expect(page).toContain('Files and calendar');
    expect(page).toContain('Connect Google files and calendar');
    expect(page).toMatch(/early version/i);

    expect(page).toContain('Connect your mail, files and calendar');
    expect(page).toContain('action="/settings/connect/oauth/start"');
    process.env.MICROSOFT_CLIENT_ID = 'mid'; process.env.MICROSOFT_CLIENT_SECRET = 'ms'; // set, but Microsoft is switched off for now
    // The browser follows the redirect to the provider's sign-in page only if the page's policy allows forms to go there (it did not, and the button did nothing).
    expect((await go('/settings')).res.headers.get('content-security-policy')).toMatch(/form-action 'self' [^;]*https:\/\/accounts\.google\.com/);
    expect((await go('/settings')).text).not.toContain('Connect with Microsoft');
    for (const path of ['/settings/connect/oauth/start', '/settings/mailboxes/oauth/start', '/settings/workplace/oauth/start']) expect((await go(path, { provider: 'microsoft', username: 'me@work.example.test' })).res.status, path).toBe(400);
    delete process.env.MICROSOFT_CLIENT_ID; delete process.env.MICROSOFT_CLIENT_SECRET;
    const all = await go('/settings/connect/oauth/start', { provider: 'google', username: 'me@work.example.test' });
    const allTo = new URL(all.res.headers.get('location')!);
    expect(allTo.searchParams.get('scope')).toMatch(/mail\.google\.com.*drive\.readonly.*calendar\.readonly/);
    expect(allTo.searchParams.get('redirect_uri')).toBe('https://app.example.test/settings/connect/oauth/callback');
    expect((await go('/settings/connect/oauth/callback?code=x&state=forged')).res.status).toBe(400);
    const start = await go('/settings/workplace/oauth/start', { provider: 'google', username: 'me@work.example.test' });
    expect(start.res.status).toBe(303);
    const to = new URL(start.res.headers.get('location')!);
    expect(to.searchParams.get('scope')).toContain('drive.readonly');
    expect(to.searchParams.get('scope')).not.toContain('drive.file'); // saving was not ticked
    expect(to.searchParams.get('redirect_uri')).toBe('https://app.example.test/settings/workplace/oauth/callback');
    const cb = await go('/settings/workplace/oauth/callback?code=x&state=forged');
    expect(cb.res.status).toBe(400);
    expect(cb.text).toContain('not valid');

    // an account that is already connected (the network is offline here, so the problem is shown in plain words)
    const id = await open(o.actor.dal, o.actor.profileId, 'google_workspace', ['drive.readonly', 'calendar.readonly']);
    await putCredentials(o.actor.dal, id, { kind: 'oauth', access_token: 'SECRET-ACCESS', refresh_token: 'SECRET-REFRESH', expires_at: Date.now() + 3_600_000 });
    await o.actor.dal.insert('workplace_accounts', { connection_id: id, auth: 'google', username: 'me@work.example.test', files: [{ id: 'F1', name: 'Price files', kind: 'folder' }] });
    page = (await go('/settings')).text;
    expect(page).toContain('me@work.example.test');
    expect(page).toContain('Price files');
    expect(page).toContain('Read only');
    const inbox = (await go('/inbox')).text; // the day-one brief appears once something is connected
    expect(inbox).toContain('What I have so far');
    expect(inbox).toContain('Model use today');
    const sync = await go(`/settings/workplace/${id}/sync`, {});
    expect(sync.text).toContain('Offline mode is on');
    const choose = await go(`/settings/workplace/${id}/choose`, {});
    expect(choose.res.status).toBe(400);

    expect((await go(`/settings/connections/${id}/revoke`, {})).res.status).toBe(303);
    page = (await go('/settings')).text;
    expect(page).toContain('Revoked');
    expect(page).not.toContain(`/settings/workplace/${id}/sync`);
    for (const t of [page, sync.text, choose.text, cb.text, start.text]) expect(t).not.toMatch(/SECRET-ACCESS|SECRET-REFRESH/);
  } finally { server.close(); }
});

// The whole return trip through the real web server, with a stand-in for Google's token service: start, come back from Google signed in, and both connections exist.
import { createServer } from 'node:http';
import { listMailboxes } from '../integrations/mailbox.ts';
import { listWorkplace } from '../integrations/files.ts';

test('Connect with Google, end to end: the redirect to Google carries the right scopes, the return makes the mailbox and the files account, and the page says so', async () => {
  const fake = createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ access_token: 'ACCESS-XYZ', refresh_token: 'REFRESH-XYZ', expires_in: 3600 })); }); });
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
  const fakePort = (fake.address() as AddressInfo).port;
  const saved2 = { t: process.env.GOOGLE_TOKEN_URL, h: process.env.NET_ALLOW_HOSTS };
  process.env.GOOGLE_TOKEN_URL = `http://127.0.0.1:${fakePort}/token`; process.env.NET_ALLOW_HOSTS = '127.0.0.1';
  const db = await appDb();
  const o = await org(db);
  const jev: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('down'); } } };
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => '' } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, body?: Record<string, string>) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  try {
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
    const start = await go('/settings/connect/oauth/start', { provider: 'google', username: 'me@gmail.test' });
    const google = new URL(start.res.headers.get('location')!);
    expect(google.hostname).toBe('accounts.google.com');
    const state = google.searchParams.get('state')!;
    // Google sends the person back with a code and the same state
    const back = await go(`/settings/connect/oauth/callback?code=4/0AfakeCode&state=${state}&scope=x`);
    expect(back.res.status).toBe(303);
    expect(back.res.headers.get('location')).toBe('/settings?ok=connect.done');
    expect((await go('/settings?ok=connect.done')).text).toContain('Connected. Reading your mail has started.');
    expect((await listMailboxes(o.actor.dal)).map((m) => [m.username, m.status])).toEqual([['me@gmail.test', 'connected']]);
    expect((await listWorkplace(o.actor.dal)).map((w) => [w.username, w.status])).toEqual([['me@gmail.test', 'connected']]);
    // the same return again does nothing: the state works once
    expect((await go(`/settings/connect/oauth/callback?code=4/0AfakeCode&state=${state}`)).res.status).toBe(400);
  } finally { server.close(); fake.close(); if (saved2.t === undefined) delete process.env.GOOGLE_TOKEN_URL; else process.env.GOOGLE_TOKEN_URL = saved2.t; if (saved2.h === undefined) delete process.env.NET_ALLOW_HOSTS; else process.env.NET_ALLOW_HOSTS = saved2.h; }
});
