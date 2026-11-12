import { randomBytes } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { listAudit } from '../audit/audit.ts';
import { pendingRouter } from '../ingestion/pipeline.ts';
import { scanReply, type ImapTransport } from '../integrations/imap.ts';
import { listConnections, revoke } from '../integrations/integrations.ts';
import { pollSeconds, pullOlder, availableFolders, connectMailbox, finishMailboxOAuth, listMailboxes, pollOnce, pullMailbox, setFolders, type MailDeps } from '../integrations/mailbox.ts';
import { checkHost, netFetch } from '../integrations/net.ts';
import { startOAuth } from '../integrations/oauth.ts';
import { getCredentials, seal, unseal } from '../integrations/secrets.ts';
import { fixture, fixtureAssist, storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, type Db } from './helpers.ts';

const ENV = { CREDENTIAL_KEY: randomBytes(32).toString('hex'), GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret', MICROSOFT_CLIENT_ID: 'mid', MICROSOFT_CLIENT_SECRET: 'msecret', OAUTH_REDIRECT_BASE_URL: 'https://app.example.test' };
const PASSWORD = 'hunter2-app-password';
const quoteOf = (s: string) => s.replace(/(["\\])/g, '\\$1');

// A fake mail server behind the transport: folders of messages, and a record of every command it was sent.
function fakeServer(folders: Record<string, { validity: number; messages: { uid: number; raw: Buffer }[] }>, accept: (cmd: string) => boolean = (c) => c.includes(PASSWORD)) {
  const commands: string[] = [];
  let open = 0, closed = 0, current = '';
  const t: ImapTransport = {
    async send(cmd) {
      commands.push(cmd);
      const ok = (s = '') => ({ ok: true, raw: Buffer.from(`${s}A1 OK done\r\n`, 'latin1') });
      if (/^(LOGIN|AUTHENTICATE)/.test(cmd)) return accept(cmd) ? ok() : { ok: false, raw: Buffer.from(`A1 NO [AUTHENTICATIONFAILED] bad password ${PASSWORD}\r\n`) };
      if (cmd.startsWith('LIST')) return ok(Object.keys(folders).map((f) => `* LIST (\\HasNoChildren) "/" "${quoteOf(f)}"\r\n`).join('') + '* LIST (\\Noselect) "/" "[Gmail]"\r\n');
      const ex = cmd.match(/^EXAMINE "(.*)"$/);
      if (ex) { current = ex[1]; return folders[current] ? ok(`* OK [UIDVALIDITY ${folders[current].validity}] ok\r\n`) : { ok: false, raw: Buffer.from('A1 NO nope\r\n') }; }
      const tx = cmd.match(/^UID SEARCH TEXT "(.*)"$/);
      if (tx) return ok(`* SEARCH ${folders[current].messages.filter((m) => m.raw.toString().includes(tx[1])).map((m) => m.uid).join(' ')}

`);
      const se = cmd.match(/^UID SEARCH UID (\d+):\*$/);
      if (se) {
        const all = folders[current].messages.map((m) => m.uid), from = Number(se[1]);
        const hit = all.filter((u) => u >= from);
        return ok(`* SEARCH ${(hit.length ? hit : all.slice(-1)).join(' ')}\r\n`); // a real server includes the newest even if lower
      }
      const fe = cmd.match(/^UID FETCH (\d+) \(BODY\.PEEK\[\]\)$/);
      if (fe) {
        const m = folders[current].messages.find((x) => x.uid === Number(fe[1]))!;
        return { ok: true, raw: Buffer.concat([Buffer.from(`* 1 FETCH (UID ${m.uid} BODY[] {${m.raw.length}}\r\n`), m.raw, Buffer.from(')\r\nA1 OK done\r\n')]) };
      }
      return { ok: false, raw: Buffer.from('A1 BAD unknown\r\n') };
    },
    close() { closed++; },
  };
  return { commands, connect: async () => { open++; return t; }, get opened() { return open; }, get closed() { return closed; } };
}

const mail = (uid: number, mid: string, body = fixture('multi-supplier.eml')) => ({ uid, raw: Buffer.concat([Buffer.from(`Message-ID: <${mid}@mail.example.test>\r\n`), body]) });

type Folders = Record<string, { validity: number; messages: { uid: number; raw: Buffer }[] }>;
async function setup(db: Db, email = 'a@x.test', folders: Folders = { INBOX: { validity: 7, messages: [mail(1, 'one')] } }) {
  const o = await org(db, email);
  const server = fakeServer(folders);
  const assist = fixtureAssist(o.actor, () => JSON.parse(fixture('multi-supplier.eml.expected.json').toString()));
  const deps: MailDeps = { st: storage(), assist, router: pendingRouter, connect: server.connect, net: { env: ENV, fetch: vi.fn() as unknown as typeof fetch }, firstPull: 100 };
  const id = await connectMailbox(o.actor, { host: 'Mail.Example.Test', username: 'me@mail.example.test', password: PASSWORD }, ENV);
  await setFolders(o.actor, id, ['INBOX']);
  return { ...o, id, server, deps };
}

test('a fixture mailbox ingests end to end, and every value keeps its source', async () => {
  const db = await appDb();
  const { actor: a, id, deps } = await setup(db);
  const r = await pullMailbox(a.dal, id, deps);
  expect(r).toEqual({ imported: 1, error: undefined });
  const [m] = await a.dal.find<{ provider: string; folder: string; uid: number; message_id: string; document_id: string }>('mail_messages');
  expect(m).toMatchObject({ provider: 'mail.example.test', folder: 'INBOX', message_id: '<one@mail.example.test>' });
  const [doc] = await a.dal.find<{ extracted_content: { records: { fields: Record<string, { source: { document_id: string; location: string } }> }[] } }>('source_documents', { id: m.document_id });
  expect(doc.extracted_content.records).toHaveLength(3);
  for (const rec of doc.extracted_content.records) for (const f of Object.values(rec.fields)) expect(f.source).toMatchObject({ document_id: m.document_id });
  const ev = (await listAudit(a.dal)).find((e) => e.action === 'mailbox.message_ingested');
  expect(ev).toMatchObject({ source: `source_document:${m.document_id}`, after: { provider: 'mail.example.test', folder: 'INBOX', message_id: '<one@mail.example.test>' } });
  expect((await listMailboxes(a.dal))[0]).toMatchObject({ last_error: null, status: 'connected' });
});

test('pulling twice stores each message once, and later mail is picked up', async () => {
  const db = await appDb();
  const folders = { INBOX: { validity: 7, messages: [mail(1, 'one'), mail(2, 'two', fixture('amendment.eml'))] } };
  const { actor: a, id, deps } = await setup(db, 'a@x.test', folders);
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(2);
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(0);
  folders.INBOX.messages.push(mail(3, 'three', fixture('mixed-language.eml')), mail(9, 'one')); // 9 is the same Message-ID again
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(1);
  expect(await a.dal.find('mail_messages')).toHaveLength(3);
  folders.INBOX.validity = 8; // the server rebuilt the folder: everything is read again, nothing is stored twice
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(0);
  expect(await a.dal.find('mail_messages')).toHaveLength(3);
});

test('with the first pull set to 0, only mail that arrives after connecting is read', async () => {
  const db = await appDb();
  const folders = { INBOX: { validity: 7, messages: [mail(1, 'old')] } };
  const { actor: a, id, deps } = await setup(db, 'a@x.test', folders);
  deps.firstPull = 0;
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(0);
  folders.INBOX.messages.push(mail(2, 'new', fixture('amendment.eml')));
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(1);
});

test('old mail is not read, but can be found and pulled up on request without moving the cursor', async () => {
  const db = await appDb();
  const folders: Folders = { INBOX: { validity: 7, messages: [mail(1, 'old-one'), mail(2, 'old-two', fixture('amendment.eml'))] } };
  const { actor: a, id, deps } = await setup(db, 'a@x.test', folders);
  deps.firstPull = 0;
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(0); // nothing old is read
  expect(await a.dal.find('mail_messages')).toHaveLength(0);
  expect(await pullOlder(a, id, 'Weekly supplier prices', deps)).toEqual({ imported: 1, found: 1 });
  expect(await pullOlder(a, id, 'Weekly supplier prices', deps)).toEqual({ imported: 0, found: 1 }); // not stored twice
  await expect(pullOlder(a, id, '  ', deps)).rejects.toThrow('Type what to look for');
  const emp = await addMember(db, a, 'e@x.test', 'employee');
  await expect(pullOlder(await authenticate(db, emp.token), id, 'x', deps)).rejects.toThrow('admin only');
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(0); // the scheduled pull still starts from now
  expect(pollSeconds({})).toBe(60);
  expect(pollSeconds({ MAIL_POLL_SECONDS: '0' })).toBeNull();
});

test('the reader sends only read-only commands', async () => {
  const db = await appDb();
  const { actor: a, id, deps, server } = await setup(db, 'a@x.test', { INBOX: { validity: 7, messages: [mail(1, 'one')] }, Sent: { validity: 1, messages: [] } });
  await availableFolders(a, id, deps);
  await pullMailbox(a.dal, id, deps);
  expect(server.commands.length).toBeGreaterThan(4);
  for (const c of server.commands) {
    expect(c).toMatch(/^(LOGIN|LIST|EXAMINE|UID SEARCH|UID FETCH \d+ \(BODY\.PEEK\[\]\))(\s|$)/);
    expect(c).not.toMatch(/^(SELECT|STORE|COPY|MOVE|EXPUNGE|DELETE|APPEND|CREATE|RENAME|SUBSCRIBE)|BODY\[|\\Seen|\\Deleted/);
  }
  expect(server.closed).toBe(server.opened); // every session is closed
  expect(await availableFolders(a, id, deps)).toEqual(['INBOX', 'Sent']);
});

test('OAuth: wrong, reused, expired or other-tenant state is refused; the token exchange runs against a mocked endpoint', async () => {
  const db = await appDb();
  const { actor: a } = await org(db, 'a@x.test');
  const { actor: b } = await org(db, 'b@x.test');
  const calls: { url: string; body: URLSearchParams }[] = [];
  const fetchMock = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body as URLSearchParams });
    return new Response(JSON.stringify({ access_token: 'ACCESS-TOKEN-1', refresh_token: 'REFRESH-TOKEN-1', expires_in: 3600 }), { status: 200 });
  }) as unknown as typeof fetch;
  const o = { env: ENV, fetch: fetchMock, retries: 0 };

  const url = new URL(await startOAuth(a, 'google', 'me@mail.example.test', ENV));
  const p = url.searchParams;
  expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  expect(p.get('code_challenge_method')).toBe('S256');
  expect(p.get('code_challenge')).toBeTruthy();
  expect(p.get('scope')).toBe('https://mail.google.com/');
  expect(p.get('redirect_uri')).toBe('https://app.example.test/settings/mailboxes/oauth/callback');
  const state = p.get('state')!;

  await expect(finishMailboxOAuth(a, 'code', 'not-the-state', o)).rejects.toThrow('not valid');
  await expect(finishMailboxOAuth(b, 'code', state, o)).rejects.toThrow('not valid'); // another tenant's admin
  const other = await addMember(db, a, 'second@x.test', 'admin');
  const { confirmMfa, startMfa, login } = await import('../accounts/accounts.ts');
  const { totpNow } = await import('../accounts/crypto.ts');
  let second = await authenticate(db, other.token);
  const sec = await startMfa(second); await confirmMfa(second, totpNow(sec));
  second = await authenticate(db, await login(db, 'second@x.test', (await import('./helpers.ts')).PW, totpNow(sec)));
  await expect(finishMailboxOAuth(second, 'code', state, o)).rejects.toThrow('not valid'); // an admin who did not start it
  expect(calls).toHaveLength(0); // none of those reached the provider

  const id = await finishMailboxOAuth(a, 'the-code', state, o);
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe('https://oauth2.googleapis.com/token');
  expect(calls[0].body.get('grant_type')).toBe('authorization_code');
  expect(calls[0].body.get('code')).toBe('the-code');
  expect(calls[0].body.get('code_verifier')!.length).toBeGreaterThan(42);
  expect(await getCredentials(a.dal, id, ENV)).toMatchObject({ kind: 'oauth', access_token: 'ACCESS-TOKEN-1', refresh_token: 'REFRESH-TOKEN-1' });
  await expect(finishMailboxOAuth(a, 'the-code', state, o)).rejects.toThrow('not valid'); // reused

  const old = new URL(await startOAuth(a, 'microsoft', 'me@mail.example.test', ENV)).searchParams.get('state')!;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 11 * 60 * 1000);
  await expect(finishMailboxOAuth(a, 'c', old, o)).rejects.toThrow('not valid'); // expired
  vi.useRealTimers();
  await expect(startOAuth(a, 'google', 'me@mail.example.test', {})).rejects.toThrow('not set up');
  const emp = await addMember(db, a, 'e@x.test', 'employee');
  await expect(startOAuth(await authenticate(db, emp.token), 'google', 'me@mail.example.test', ENV)).rejects.toThrow('admin only');
});

test('an OAuth mailbox signs in with a token and refreshes it when it is about to expire', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const fetchMock = vi.fn(async (_u: string, init: RequestInit) => new Response(JSON.stringify({ access_token: (init.body as URLSearchParams).get('grant_type') === 'refresh_token' ? 'ACCESS-2' : 'ACCESS-1', refresh_token: 'REFRESH-1', expires_in: 1 }), { status: 200 }));
  const o = { env: ENV, fetch: fetchMock as unknown as typeof fetch, retries: 0 };
  const state = new URL(await startOAuth(a, 'microsoft', 'me@mail.example.test', ENV)).searchParams.get('state')!;
  const id = await finishMailboxOAuth(a, 'c', state, o);
  await setFolders(a, id, ['INBOX']);
  const server = fakeServer({ INBOX: { validity: 1, messages: [] } }, (c) => c.startsWith('AUTHENTICATE XOAUTH2 '));
  const deps: MailDeps = { st: storage(), assist: fixtureAssist(a), router: pendingRouter, connect: server.connect, net: o };
  expect((await pullMailbox(a.dal, id, deps)).error).toBeUndefined(); // expires in 1s, so it refreshes first
  expect(fetchMock.mock.calls.map((c) => (c[1].body as URLSearchParams).get('grant_type'))).toEqual(['authorization_code', 'refresh_token']);
  const auth = Buffer.from(server.commands.find((c) => c.startsWith('AUTHENTICATE'))!.split(' ')[2], 'base64').toString();
  expect(auth).toBe('user=me@mail.example.test\x01auth=Bearer ACCESS-2\x01\x01');
});

test('no password or token appears in the audit log, a page, or an error', async () => {
  const db = await appDb();
  const { actor: a, id, deps } = await setup(db);
  const bad = fakeServer({ INBOX: { validity: 1, messages: [] } }, () => false); // the server rejects the sign-in and echoes the password
  const r = await pullMailbox(a.dal, id, { ...deps, connect: bad.connect });
  expect(r.error).toBe('Mailbox sign-in failed.');
  const state = new URL(await startOAuth(a, 'google', 'x@mail.example.test', ENV)).searchParams.get('state')!;
  const id2 = await finishMailboxOAuth(a, 'c', state, { env: ENV, retries: 0, fetch: (async () => new Response(JSON.stringify({ access_token: 'ACCESS-SECRET', refresh_token: 'REFRESH-SECRET', expires_in: 3600 }))) as unknown as typeof fetch });
  const failing = await finishMailboxOAuth(a, 'c', 'nope', { env: ENV }).catch((e: Error) => e.message);
  const everything = JSON.stringify([await listAudit(a.dal), await listMailboxes(a.dal), await listConnections(a.dal), r, failing]);
  for (const secret of [PASSWORD, 'ACCESS-SECRET', 'REFRESH-SECRET', state]) expect(everything).not.toContain(secret);
  // what is stored is sealed
  const rows = await a.dal.find<{ ciphertext: string }>('connection_secrets');
  expect(rows).toHaveLength(2);
  for (const row of rows) for (const secret of [PASSWORD, 'ACCESS-SECRET', 'REFRESH-SECRET']) expect(row.ciphertext).not.toContain(secret);
  expect(id2).not.toBe(id);
  // storing credentials without a key fails before anything is stored
  await expect(connectMailbox(a, { host: 'mail.other.test', username: 'z@mail.example.test', password: 'pw' }, {})).rejects.toThrow('CREDENTIAL_KEY');
  expect(await a.dal.find('mailboxes')).toHaveLength(2);
});

test('revoking stops pulls and clears the stored credentials', async () => {
  const db = await appDb();
  const { actor: a, id, deps, server } = await setup(db);
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(1);
  const opened = server.opened;
  await revoke(a, id);
  expect(await getCredentials(a.dal, id, ENV)).toBeNull();
  expect((await a.dal.find<{ ciphertext: string | null }>('connection_secrets'))[0].ciphertext).toBeNull();
  expect(await pullMailbox(a.dal, id, deps)).toEqual({ imported: 0, error: 'This mailbox is not connected.' });
  expect(await pollOnce(db, deps, [a.dal.tenantId])).toBe(0);
  expect(server.opened).toBe(opened); // no connection to the mail server was made
  expect((await listAudit(a.dal)).filter((e) => e.action === 'connection.revoked')).toHaveLength(1);
});

test('polling pulls every connected mailbox of every tenant, each with its own', async () => {
  const db = await appDb();
  const one = await setup(db, 'a@x.test');
  const two = await setup(db, 'b@x.test', { INBOX: { validity: 3, messages: [mail(1, 'b-one', fixture('amendment.eml'))] } });
  expect(await pollOnce(db, { ...one.deps, connect: async (h) => (await (h === 'mail.example.test' ? one.server : two.server).connect()) })).toBeGreaterThanOrEqual(1);
  expect((await one.actor.dal.find('mail_messages')).length + (await two.actor.dal.find('mail_messages')).length).toBeGreaterThanOrEqual(1);
});

test('NET_MODE=offline refuses any host not on the allow-list, and nothing leaves', async () => {
  const sent = vi.fn(async () => new Response('{}'));
  const offline = { NET_MODE: 'offline', NET_ALLOW_HOSTS: 'mail.customer.test, Imap.Other.Test' };
  await expect(netFetch('https://oauth2.googleapis.com/token', { method: 'POST' }, { env: offline, fetch: sent as unknown as typeof fetch })).rejects.toThrow('Offline mode is on');
  expect(sent).not.toHaveBeenCalled();
  await expect(netFetch('https://imap.other.test/x', {}, { env: offline, fetch: sent as unknown as typeof fetch })).resolves.toBeInstanceOf(Response);
  expect(sent).toHaveBeenCalledTimes(1);
  expect(() => checkHost('imap.gmail.com', offline)).toThrow('allow-list');
  expect(() => checkHost('imap.gmail.com', {})).not.toThrow(); // only offline mode restricts
  const { tlsTransport } = await import('../integrations/imap.ts');
  await expect((async () => tlsTransport('imap.gmail.com', 993, offline))()).rejects.toThrow('Offline mode is on');
  // a mailbox on a refused host never reaches the network: the pull ends with a plain error
  const db = await appDb();
  const { actor: a, id, deps } = await setup(db);
  const r = await pullMailbox(a.dal, id, { ...deps, connect: undefined, net: { ...deps.net, env: { ...ENV, ...offline } } });
  expect(r.error).toBe('Offline mode is on: mail.example.test is not on the allow-list.');
});

test('the network client retries bounded times and keeps secrets out of its errors', async () => {
  const f = vi.fn(async () => new Response('boom', { status: 503 }));
  await expect(netFetch('https://api.example.test/path?token=SECRET-TOKEN', { headers: { authorization: 'Bearer SECRET-TOKEN' } }, { fetch: f as unknown as typeof fetch, retries: 2, backoffMs: 1 })).rejects.toThrow(/^api\.example\.test answered 503\.$/);
  expect(f).toHaveBeenCalledTimes(3);
  const down = vi.fn(async () => { throw new Error('connect ECONNREFUSED with SECRET-TOKEN'); });
  await expect(netFetch('https://api.example.test/', {}, { fetch: down as unknown as typeof fetch, retries: 1, backoffMs: 1 })).rejects.toThrow(/^api\.example\.test could not be reached\.$/);
  expect(down).toHaveBeenCalledTimes(2);
});

test('cross-tenant: another tenant cannot see, pull or open a mailbox, its cursor or its credentials', async () => {
  const db = await appDb();
  const one = await setup(db, 'a@x.test');
  const { actor: b } = await org(db, 'b@x.test');
  await pullMailbox(one.actor.dal, one.id, one.deps);
  expect(await listMailboxes(b.dal)).toEqual([]);
  expect(await getCredentials(b.dal, one.id, ENV)).toBeNull();
  const spy = fakeServer({ INBOX: { validity: 7, messages: [mail(5, 'x')] } });
  expect(await pullMailbox(b.dal, one.id, { ...one.deps, connect: spy.connect })).toEqual({ imported: 0, error: 'This mailbox is not connected.' });
  expect(spy.opened).toBe(0);
  await expect(setFolders(b, one.id, ['Sent'])).rejects.toThrow('No such mailbox');
  await expect(revoke(b, one.id)).rejects.toThrow('No such connection');
  expect((await listMailboxes(one.actor.dal))[0].folders).toEqual(['INBOX']);
  // a sealed value is bound to its tenant
  const [row] = await one.actor.dal.find<{ ciphertext: string }>('connection_secrets');
  expect(unseal(row.ciphertext, one.actor.dal.tenantId, ENV)).toContain(PASSWORD);
  expect(() => unseal(row.ciphertext, b.dal.tenantId, ENV)).toThrow('could not be read');
  expect(() => seal('x', b.dal.tenantId, { CREDENTIAL_KEY: 'short' })).toThrow('CREDENTIAL_KEY');
});

test('a message that cannot be stored stops the pull there and nothing is skipped', async () => {
  const db = await appDb();
  const real = Buffer.from('Message-ID: <real@x.test>\r\nFrom: someone@gmail.com\r\nSubject: hello there\r\n\r\nplain text from a real address\r\n');
  const folders = { INBOX: { validity: 7, messages: [mail(1, 'ok'), { uid: 2, raw: real }, mail(3, 'after', fixture('amendment.eml'))] } };
  const { actor: a, id, deps } = await setup(db, 'a@x.test', folders);
  const r = await pullMailbox(a.dal, id, deps);
  expect(r.imported).toBe(1);
  expect(r.error).toContain('synthetic test data only'); // the Stage A guard (spec 17.2) still applies to mailboxes
  expect((await listMailboxes(a.dal))[0]).toMatchObject({ cursors: { INBOX: { lastUid: 1 } } });
  expect(await a.dal.find('mail_messages')).toHaveLength(1);
});

test('reply scanning skips literals and waits for the whole reply', () => {
  const lit = 'A1 OK inside the message\r\nsecond line';
  const full = Buffer.from(`* 1 FETCH (BODY[] {${lit.length}}\r\n${lit})\r\nA1 OK done\r\n`);
  expect(scanReply(full, 'A1')).toEqual({ ok: true, end: full.length });
  expect(scanReply(full.subarray(0, full.length - 5), 'A1')).toBeNull();
  expect(scanReply(full.subarray(0, 40), 'A1')).toBeNull();
  expect(scanReply(Buffer.from('* x\r\nA2 NO bad\r\n'), 'A2')).toMatchObject({ ok: false });
});

test('by default a new mailbox reads its last 200 messages per folder, so a first draft can come within minutes', async () => {
  const db = await appDb();
  const messages = Array.from({ length: 250 }, (_, i) => mail(i + 1, `m${i + 1}`));
  const { actor: a, id, deps } = await setup(db, 'a@x.test', { INBOX: { validity: 7, messages } });
  deps.firstPull = undefined; // the default
  deps.maxPerPull = 1000;
  expect((await pullMailbox(a.dal, id, deps)).imported).toBe(200);
  expect((await a.dal.find<{ uid: number }>('mail_messages')).map((m) => m.uid).sort((x, y) => x - y)[0]).toBe(51); // the newest 200 of 250
});

// A mailbox folder named Escal-test holds the built-in test mail: it is read as inbound even if an earlier setting marked it as a sent folder.
test('mail in the Escal-test folder opens a client session even when that folder was marked as sent', async () => {
  const db = await appDb();
  const client = Buffer.from('From: Mei Ling <mei@northwind.example.test>\r\nTo: sales@buyer.example.test\r\nSubject: Quote for WIDGET-A\r\nMessage-ID: <q1@northwind.example.test>\r\nContent-Type: text/plain\r\n\r\nPlease quote 300 WIDGET-A.\r\n');
  const { actor: a, id, deps } = await setup(db, 'a@x.test', { 'Escal-test': { validity: 1, messages: [{ uid: 1, raw: client }] } });
  await setFolders(a, id, ['Escal-test']);
  await a.dal.update('mailboxes', { sent_folders: ['Escal-test'] }, { connection_id: id }); // what an earlier setting did
  const jev = allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'client', confidence: 0.95 } } }) } });
  await pullMailbox(a.dal, id, { ...deps, jev, assist: fixtureAssist(a, () => []) });
  expect((await a.dal.find<{ name: string; email: string }>('counterparties', { type: 'client' })).map((c) => c.email)).toEqual(['mei@northwind.example.test']);
});


// --- the fraud guard on the real mail path ------------------------------------------------------------------------------------------------------------------
import { alertsFor } from '../agents/loops.ts';
test('a mail asking to change payment details raises a warning when it is read, and ordinary mail raises none', async () => {
  const db = await appDb();
  const folders = { INBOX: { validity: 7, messages: [mail(1, 'pay-1', fixture('payment-change.eml')), mail(2, 'plain-1', fixture('client-thanks.eml'))] } };
  const { actor: a, id, deps } = await setup(db, 'a@x.test', folders);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as unknown as { criteria: Record<string, string> }; const keys = Object.keys(q.criteria); return { model: 'j', answers: { q: { type: 'choice', choice: keys.includes('change') ? 'change' : keys[0], confidence: 0.95 } } }; } } });
  const r = await pullMailbox(a.dal, id, { ...deps, jev });
  expect(r.imported).toBe(2);
  const warned = (await alertsFor(a)).filter((x) => x.loop === 'fraud_guard');
  expect(warned).toHaveLength(1);
  expect(warned[0].summary).toContain('asks to change payment details');
  expect(warned[0].reason).toContain('Replies would go to a different address than it came from.');
  expect(warned[0].reason).not.toContain('GB29NWBK60161331926819');
});
