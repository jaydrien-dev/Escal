import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import type { Jev } from '../decisions/jev.ts';
import { listen } from '../web/server.ts';
import { fixtureAssist, storage } from './fixtures.ts';
import { appDb, org, PW } from './helpers.ts';

const KEYS = { CREDENTIAL_KEY: 'ab'.repeat(32), NET_MODE: 'offline', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gs', OAUTH_REDIRECT_BASE_URL: 'https://app.example.test' };
const saved: Record<string, string | undefined> = {};
beforeAll(() => { for (const [k, v] of Object.entries(KEYS)) { saved[k] = process.env[k]; process.env[k] = v; } });
afterAll(() => { for (const k of Object.keys(KEYS)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

test('Settings: connect, status, folders, pull, revoke work on the page, and no password is shown', async () => {
  const db = await appDb();
  const o = await org(db);
  const jev: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('down'); } } };
  const server = await listen(db, storage(), 0, { jev, writer: { model: 'x', promptVersion: 'x', write: async () => '' }, assist: fixtureAssist(o.actor) });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, body?: Record<string, string>) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  try {
    await go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
    const PASSWORD = 'page-test-app-password';
    const c = await go('/settings/mailboxes/connect', { host: 'mail.example.test', port: '993', username: 'me@mail.example.test', password: PASSWORD });
    expect(c.res.status).toBe(303);
    let page = (await go('/organisation/settings')).text;
    expect(page).toContain('me@mail.example.test');
    expect(page).toContain('Mailboxes');
    expect(page).toContain('Connect with Google');
    expect(page).toContain('nothing is read'); // no folders chosen yet
    expect(page).toMatch(/early version/i);
    const [conn] = await o.actor.dal.find<{ id: string }>('integration_connections', { provider: 'mailbox' });

    // the network is offline in this test: the problem is shown in plain words, with no secret in it
    const pull = await go(`/settings/mailboxes/${conn.id}/pull`, {});
    expect(pull.text).toContain('Offline mode is on');
    const fromHome = await go('/chat/pull', {}); // the same pull from the workspace home: the problem is said in plain words there too
    expect(fromHome.text).toContain('Offline mode is on'); expect(fromHome.text).toContain('action="/chat/briefing"');
    expect(page).toContain(`/settings/mailboxes/${conn.id}/testmail`); // the button that adds synthetic test emails to a folder called Escal-test
    const testmail = await go(`/settings/mailboxes/${conn.id}/testmail`, {});
    expect(testmail.res.status).toBe(400);
    expect(testmail.text).toContain('Offline mode is on'); // nothing was written
    const folders = await go(`/settings/mailboxes/${conn.id}/folders/load`, {});
    expect(folders.res.status).toBe(400);
    expect((await go(`/settings/mailboxes/${conn.id}/folders/save`, { folder: 'INBOX' })).res.status).toBe(303);
    expect((await go('/organisation/settings')).text).toContain('INBOX');

    const start = await go('/settings/mailboxes/oauth/start', { provider: 'google', username: 'me@mail.example.test' });
    expect(start.res.status).toBe(303);
    expect(start.res.headers.get('location')).toMatch(/^https:\/\/accounts\.google\.com\/.*code_challenge_method=S256/);
    const cb = await go('/settings/mailboxes/oauth/callback?code=x&state=forged');
    expect(cb.res.status).toBe(400);
    expect(cb.text).toContain('not valid');

    expect((await go(`/settings/connections/${conn.id}/revoke`, {})).res.status).toBe(303);
    page = (await go('/organisation/settings')).text;
    expect(page).toContain('Revoked');
    expect(page).not.toContain(`/settings/mailboxes/${conn.id}/pull`);
    for (const t of [page, pull.text, folders.text, cb.text]) expect(t).not.toContain(PASSWORD);
  } finally { server.close(); }
});
