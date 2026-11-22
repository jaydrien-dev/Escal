import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { orgState } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, appDb, org, PW } from './helpers.ts';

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
  const admin = browser(base);
  await admin.go('/login', { email: 'a@x.test', password: PW, code: totpNow(o.secret) });
  return { db, o, server, base, admin, newBrowser: () => browser(base) };
}

test('there is no Settings tab: User settings is reached from the account icon, sorted under headers, with a search', async () => {
  const s = await boot();
  try {
    const home = (await s.admin.go('/chat')).text;
    expect(home.match(/<nav class="tabs"[^>]*>(.*?)<\/nav>/)![1]).not.toContain('Settings');
    expect(home).toContain('href="/settings" aria-label="User settings"');
    const page = (await s.admin.go('/settings')).text;
    expect(page).toContain('<h1>User settings</h1>');
    for (const h of ['Profile', 'Security', 'Language', 'Time away', 'The platform and your helpers']) expect(page).toContain(`>${h}</h2>`);
    expect(page).toContain('role="search"'); expect(page).toContain('class="settings-toc"');
    // what moved out or was removed is not here
    for (const a of ['/settings/limit', '/settings/invite', '/settings/sending', '/settings/fx', '/settings/stages']) expect(page).not.toContain(`action="${a}"`);
    expect(page).not.toContain('Automatic approval is off');
    // the search narrows to what matches, opened
    const found = (await s.admin.go('/settings?q=password')).text;
    expect(found).toContain('action="/settings/password"'); expect(found).not.toContain('action="/settings/away"'); expect(found).toMatch(/<details class="fold" id="s-password" open>/);
    expect((await s.admin.go('/settings?q=zzzzqq')).text).toContain('No setting matches that.');
  } finally { s.server.close(); }
});

test('user settings: your details, your password, sign out everywhere, and a member sees the same page', async () => {
  const s = await boot();
  try {
    const saved = await s.admin.go('/settings/profile', { name: 'Ada Admin', phone: '+60 12 345 6789' });
    expect(saved.at).toBe('/settings?ok=profile.saved');
    const page = (await s.admin.go(saved.at!)).text;
    expect(page).toContain('Saved.'); expect(page).toContain('value="Ada Admin"'); expect(page).toContain('value="+60 12 345 6789"');
    expect((await s.admin.go('/settings/profile', { name: ' ', phone: '' })).text).toContain('Please write your name.');

    // a member sees the personal page and no business-wide settings
    await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = s.newBrowser(); await emp.go('/login', { email: 'e@x.test', password: PW });
    const mine = (await emp.go('/settings')).text;
    expect(mine).toContain('User settings'); expect(mine).toContain('action="/settings/password"');
    expect((await emp.go('/organisation/settings')).at).toBe('/organisation');

    // password: needs the current one, then every sign-in ends and the new one works
    expect((await emp.go('/settings/password', { current: 'wrong wrong wrong', next: 'a brand new password' })).text).toContain('not your current password');
    expect((await emp.go('/settings/password', { current: PW, next: 'short' })).text).toContain('at least 10');
    expect((await emp.go('/settings/password', { current: PW, next: 'a brand new password' })).at).toBe('/login');
    expect((await emp.go('/settings')).at).toBe('/login'); // signed out
    expect((await s.newBrowser().go('/login', { email: 'e@x.test', password: PW })).res.status).toBe(401);
    const again = s.newBrowser(); expect((await again.go('/login', { email: 'e@x.test', password: 'a brand new password' })).res.status).toBe(303);
    // sign out everywhere
    expect((await again.go('/settings/signout-all', {})).at).toBe('/login');
    expect((await again.go('/settings')).at).toBe('/login');
  } finally { s.server.close(); }
});

test('Organisation settings is the second tab of the Organisation page, for admins: the business-wide settings under headers, with a search', async () => {
  const s = await boot();
  try {
    const overview = (await s.admin.go('/organisation')).text;
    expect(overview).toContain('class="seg orgtabs"'); expect(overview).toMatch(/href="\/organisation" aria-current="page">Overview/); expect(overview).toContain('href="/organisation/settings">Organisation settings');
    const page = (await s.admin.go('/organisation/settings')).text;
    expect(page).toContain('<h1>Organisation settings</h1>'); expect(page).toMatch(/href="\/organisation\/settings" aria-current="page">Organisation settings/);
    for (const h of ['Connections', 'Sending and approvals', 'Limits and time', 'Business details', 'Goals', 'Your data', 'Reports and tools']) expect(page).toContain(`>${h}</h2>`);
    for (const a of ['/settings/sending', '/settings/autopilot', '/settings/limit', '/settings/company', '/settings/fx', '/settings/stages', '/settings/thresholds', '/settings/languages', '/settings/goals/add', '/settings/objectives/add', '/settings/import', '/settings/export']) expect(page).toContain(`action="${a}"`);
    for (const gone of ['Automatic approval is off', 'action="/settings/invite"']) expect(page).not.toContain(gone);
    const found = (await s.admin.go('/organisation/settings?q=exchange')).text;
    expect(found).toContain('action="/settings/fx"'); expect(found).not.toContain('action="/settings/limit"');
    // saving comes back to this tab, with the notice
    const saved = await s.admin.go('/settings/limit', { limit: '7' });
    expect(saved.at).toBe('/organisation/settings?ok=settings.saved');
    expect((await s.admin.go(saved.at!)).text).toContain('value="7"');
  } finally { s.server.close(); }
});

test('members are managed on the Organisation page: make admin or member, suspend, reinstate', async () => {
  const s = await boot();
  try {
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const page = (await s.admin.go('/organisation')).text;
    expect(page).toContain(`action="/settings/members/${e.profileId}/role"`); expect(page).toContain('Make admin'); expect(page).toContain(`action="/settings/members/${e.profileId}/suspend"`);
    expect(page).not.toContain(`/settings/members/${s.o.profileId}/`); // not on yourself
    const r = await s.admin.go(`/settings/members/${e.profileId}/suspend`, {});
    expect(r.at).toBe('/organisation?ok=members.suspended');
    const after = (await s.admin.go(r.at!)).text;
    expect(after).toContain('Suspended'); expect(after).toContain(`action="/settings/members/${e.profileId}/reinstate"`);
    expect((await s.admin.go(`/settings/members/${e.profileId}/reinstate`, {})).at).toBe('/organisation?ok=members.reinstated');
    expect((await s.admin.go(`/settings/members/${e.profileId}/role`, { role: 'admin' })).at).toMatch(/^\/organisation\?ok=members\.role/);
    expect((await orgState(s.o.actor)).inOrg).toBe(true);
  } finally { s.server.close(); }
});

test('the bell lists newest first, and an alert that comes up again rises to the top as unread instead of appearing twice', async () => {
  const { raiseAlert } = await import('../agents/loops.ts');
  const { randomUUID } = await import('node:crypto');
  const s = await boot();
  try {
    const mkClient = async (name: string) => { const id = randomUUID(); await s.o.actor.dal.insert('counterparties', { id, type: 'client', name, terms: {} }); return `counterparty:${id}`; };
    const who = { id: 'mail_event', agent: 'admin' as const };
    const f = (src: string, key: string, summary: string) => ({ key, summary, reason: 'Nothing was sent back', source: src, link: '/inbox' });
    const sx = await mkClient('One'), sy = await mkClient('Two');
    const idX = (await raiseAlert(s.o.actor.dal, who, f(sx, 'x', 'Mei Ling wrote')))!;
    await new Promise((r) => setTimeout(r, 15));
    await raiseAlert(s.o.actor.dal, who, f(sy, 'y', 'Tan Co wrote'));
    let full = '';
    const bell = async () => { full = (await s.admin.go('/helpers')).text; return full.slice(full.indexOf('class="npop"'), full.indexOf('class="ndrawer"')); };
    let b = await bell();
    expect(b.indexOf('Tan Co wrote')).toBeLessThan(b.indexOf('Mei Ling wrote')); // newest first

    await new Promise((r) => setTimeout(r, 15));
    await s.admin.go('/notifications/read', { key: `alert:${idX}`, state: 'read' });
    b = await bell();
    expect(b).toMatch(/class="nrow cat-[a-z]+ unread"><details><summary[^>]*><span class="nfrom"><span class="ncat">[^<]*<\/span> <span class="udot"[^>]*><\/span>[^<]*<\/span><span class="ntext">Tan Co wrote/); // only the other one is unread
    expect(b.match(/Mei Ling wrote/g)).toHaveLength(1);
    expect(full).toContain('aria-label="1 waiting for you"');

    await new Promise((r) => setTimeout(r, 15));
    expect(await raiseAlert(s.o.actor.dal, who, f(sx, 'x', 'Mei Ling wrote again'))).toBeNull(); // the same alert, brought up
    b = await bell();
    expect(b.indexOf('Mei Ling wrote again')).toBeLessThan(b.indexOf('Tan Co wrote')); // the original rose to the top
    expect(b.match(/Mei Ling wrote/g)).toHaveLength(1); // no second one
    expect(full).toContain('aria-label="2 waiting for you"'); // and it is unread again
  } finally { s.server.close(); }
});
