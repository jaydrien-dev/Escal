import { randomBytes } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { approve } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import { setFlag } from '../config/flags.ts';
import { pendingRouter } from '../ingestion/pipeline.ts';
import { ADAPTERS, applyWorkplaceWrite, proposeCalendarEvent, setWorkplaceNet, browse, finishWorkplaceOAuth, listWorkplace, registerAdapter, requestWorkplaceWrite, setPicks, startWorkplaceOAuth, syncAccount, versionsOf, type FileSource, type FilesDeps } from '../integrations/files.ts';
import { listConnections, open, revoke, type Net } from '../integrations/integrations.ts';
import { finishMailboxOAuth } from '../integrations/mailbox.ts';
import { startOAuth } from '../integrations/oauth.ts';
import { getCredentials, putCredentials } from '../integrations/secrets.ts';
import { listItems } from '../memory/memory.ts';
import { fixture, fixtureAssist, storage } from './fixtures.ts';
import { allowPrivacy, appDb, org, type Db } from './helpers.ts';

const ENV = { CREDENTIAL_KEY: randomBytes(32).toString('hex'), GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsecret', MICROSOFT_CLIENT_ID: 'mid', MICROSOFT_CLIENT_SECRET: 'msecret', OAUTH_REDIRECT_BASE_URL: 'https://app.example.test' };
const jev = allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'general', confidence: 0.95 } } }) } });
const PASTED = fixture('pasted.txt');
const FAR = '2999-01-01T00:00:00Z'; // a change newer than any cursor

// --- a mocked Google API: a drive of folders and files, two calendars, and the token endpoint ---------------------------------------------------
interface GFile { id: string; name: string; mimeType: string; modifiedTime: string; version: string; body: Buffer }
function google() {
  const s = {
    children: {
      root: [] as GFile[],
      F1: [
        { id: 'D1', name: 'pasted', mimeType: 'application/vnd.google-apps.document', modifiedTime: '2026-11-01T00:00:00Z', version: '3', body: PASTED },
        { id: 'S1', name: 'prices', mimeType: 'application/vnd.google-apps.spreadsheet', modifiedTime: '2026-11-01T00:00:00Z', version: '1', body: fixture('prices.xlsx') },
      ] as GFile[],
      F2: [{ id: 'X2', name: 'not-picked.txt', mimeType: 'text/plain', modifiedTime: '2026-11-01T00:00:00Z', version: '1', body: Buffer.from('secret plans') }] as GFile[],
    } as Record<string, GFile[]>,
    events: { cal1: [{ id: 'E1', updated: 'u1', summary: 'Supplier call', start: { dateTime: '2026-11-12T09:00:00Z' }, end: { dateTime: '2026-11-12T10:00:00Z' } }], cal2: [{ id: 'E2', updated: 'u1', summary: 'Private', start: { date: '2026-11-13' }, end: { date: '2026-11-14' } }] } as Record<string, object[]>,
  };
  const all = () => Object.values(s.children).flat();
  const meta = (f: GFile) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, version: f.version, size: String(f.body.length) });
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url), path = u.pathname;
    if (u.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'ACCESS-TOKEN-1', refresh_token: 'REFRESH-TOKEN-1', expires_in: 3600 });
    expect((init?.headers as Record<string, string>)?.authorization).toBe('Bearer ACCESS-TOKEN-1');
    if (path === '/drive/v3/files') return Response.json({ files: (s.children[u.searchParams.get('q')!.match(/'(\w+)' in parents/)![1]] ?? []).map(meta) });
    const one = path.match(/^\/drive\/v3\/files\/(\w+)(\/export)?$/);
    if (one) { const f = all().find((x) => x.id === one[1])!; return one[2] || u.searchParams.get('alt') === 'media' ? new Response(new Uint8Array(f.body)) : Response.json(meta(f)); }
    if (path === '/calendar/v3/users/me/calendarList') return Response.json({ items: [{ id: 'cal1', summary: 'Work' }, { id: 'cal2', summary: 'Private' }] });
    const ev = path.match(/^\/calendar\/v3\/calendars\/(\w+)\/events$/);
    if (ev) return Response.json({ items: s.events[ev[1]] });
    return new Response('nope', { status: 404 });
  });
  const urls = () => fetchMock.mock.calls.map((c) => c[0] as string).filter((x) => !x.includes('oauth2.googleapis.com'));
  return { s, fetchMock, urls, o: { env: ENV, fetch: fetchMock as unknown as typeof fetch, retries: 0 } };
}

async function connectGoogle(a: Awaited<ReturnType<typeof org>>['actor'], g: ReturnType<typeof google>, write = false) {
  const state = new URL(await startWorkplaceOAuth(a, 'google', 'me@work.example.test', write, ENV)).searchParams.get('state')!;
  return finishWorkplaceOAuth(a, 'code', state, g.o);
}
const depsOf = (a: Awaited<ReturnType<typeof org>>['actor'], g: { o: FilesDeps['net'] }, extra: Partial<FilesDeps> = {}): FilesDeps => ({ st: storage(), assist: fixtureAssist(a), router: pendingRouter, jev, net: g.o, ...extra });
const PICKS = { files: [{ id: 'F1', name: 'Price files', kind: 'folder' as const }], calendars: [{ id: 'cal1', name: 'Work' }] };

async function ready(db: Db, email = 'a@x.test', write = false) {
  const o = await org(db, email), g = google();
  const id = await connectGoogle(o.actor, g, write);
  await setPicks(o.actor, id, PICKS);
  return { ...o, g, id, d: depsOf(o.actor, g) };
}

test('Google: a picked folder and calendar ingest into memory, every value with its source (mocked API)', async () => {
  const db = await appDb();
  const { actor: a, g, id, d } = await ready(db);
  const r = await syncAccount(a.dal, id, d);
  expect(r).toMatchObject({ files: 2, events: 1, skipped: [] });
  expect(r.error).toBeUndefined();

  const [doc] = await versionsOf(a.dal, id, 'D1');
  expect(doc).toMatchObject({ revision: '3', name: 'pasted' });
  const [src] = await a.dal.find<{ filename: string; extracted_content: { records: { fields: Record<string, { source: { document_id: string } }> }[] } }>('source_documents', { id: doc.document_id });
  expect(src.filename).toBe('pasted.txt'); // a Doc is exported to text
  expect((await a.dal.find<{ filename: string }>('source_documents')).map((x) => x.filename)).toContain('prices.xlsx'); // a Sheet to a spreadsheet file
  for (const rec of src.extracted_content.records) for (const f of Object.values(rec.fields)) expect(f.source).toMatchObject({ document_id: doc.document_id });
  const read = (await listAudit(a.dal)).find((e) => e.action === 'workplace.file_read' && (e.after as { file_id: string }).file_id === 'D1');
  expect(read).toMatchObject({ source: `source_document:${doc.document_id}`, after: { provider: 'google', file_id: 'D1', revision: '3' } });

  const ev = (await listItems(a, { type: 'fact' }, 'all')).find((i) => i.entity_key?.startsWith('event:'));
  expect(ev).toMatchObject({ source_reference: 'calendar_event:google:cal1/E1', trust_level: 'agent_observed', field: 'event' });
  expect(ev!.value).toMatchObject({ title: 'Supplier call' });
  expect(g.urls().length).toBeGreaterThan(0);
});

test('only the picked folder and calendar are requested; nothing else is listed or fetched', async () => {
  const db = await appDb();
  const { actor: a, g, id, d } = await ready(db);
  await syncAccount(a.dal, id, d);
  const urls = g.urls().join('\n');
  expect(urls).toContain('F1'); expect(urls).toContain('cal1');
  expect(urls).not.toContain('F2'); expect(urls).not.toContain('X2'); expect(urls).not.toContain('cal2');
  expect(urls).not.toContain('calendarList'); // picking is browsing; syncing never browses
  expect(urls).not.toContain("'root'");
  expect(g.fetchMock.mock.calls.every((c) => !c[1] || !c[1].method || c[1].method === 'GET' || String(c[0]).includes('oauth2'))).toBe(true); // every call to the provider is a read
});

test('re-syncing an unchanged file adds nothing; a changed file adds a version and keeps the old one', async () => {
  const db = await appDb();
  const { actor: a, g, id, d } = await ready(db);
  await syncAccount(a.dal, id, d);
  const docs = (await a.dal.find('source_documents')).length;
  expect(await syncAccount(a.dal, id, d)).toMatchObject({ files: 0, events: 0 }); // nothing changed since the cursor
  await a.dal.update('workplace_accounts', { cursors: {} }, { connection_id: id }); // forget the cursor: every file is looked at again
  expect(await syncAccount(a.dal, id, d)).toMatchObject({ files: 0, unchanged: 2, events: 0 }); // the stored versions stop repeats
  expect(await a.dal.find('source_documents')).toHaveLength(docs);
  expect(await a.dal.find('workplace_files')).toHaveLength(2);

  const f = g.s.children.F1[0];
  Object.assign(f, { version: '4', modifiedTime: FAR, body: Buffer.concat([PASTED, Buffer.from('\nAn extra line that was added later about delivery on Friday.\n')]) });
  expect(await syncAccount(a.dal, id, d)).toMatchObject({ files: 1, unchanged: 0 });
  const versions = await versionsOf(a.dal, id, 'D1');
  expect(versions.map((v) => v.revision).sort()).toEqual(['3', '4']);
  expect(new Set(versions.map((v) => v.document_id)).size).toBe(2); // two documents, the old one still there
  for (const v of versions) expect(await a.dal.find('source_documents', { id: v.document_id })).toHaveLength(1);

  g.s.events.cal1[0] = { id: 'E1', updated: 'u2', summary: 'Supplier call (moved)', start: { dateTime: '2026-11-13T09:00:00Z' }, end: { dateTime: '2026-11-13T10:00:00Z' } };
  expect((await syncAccount(a.dal, id, d)).events).toBe(1); // a changed event is picked up once
  expect((await syncAccount(a.dal, id, d)).events).toBe(0);
});

test('a file that is too large is skipped and said so, and the rest is still read', async () => {
  const db = await appDb();
  const { actor: a, g, id, d } = await ready(db);
  const big = { ...g.s.children.F1[1], id: 'BIG', name: 'huge.txt', mimeType: 'text/plain', body: Buffer.alloc(10_000_001, 97) };
  g.s.children.F1.push(big);
  const r = await syncAccount(a.dal, id, d);
  expect(r.files).toBe(2);
  expect(r.skipped).toEqual(['huge.txt: too large']);
});

test('Microsoft: a file and a calendar ingest into memory with source references (mocked Graph)', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const docx = Buffer.from('word file'), seen: string[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url); seen.push(u.pathname);
    if (u.hostname === 'login.microsoftonline.com') return Response.json({ access_token: 'MS-ACCESS', refresh_token: 'MS-REFRESH', expires_in: 3600 });
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer MS-ACCESS');
    if (u.pathname === '/v1.0/me/drive/items/MF/children') return Response.json({ value: [
      { id: 'M1', name: 'pasted.txt', eTag: '"e1"', lastModifiedDateTime: '2026-11-01T00:00:00Z', size: PASTED.length, file: { mimeType: 'text/plain' } },
      { id: 'M2', name: 'terms.docx', eTag: '"e2"', lastModifiedDateTime: '2026-11-01T00:00:00Z', size: docx.length, file: { mimeType: 'application/octet-stream' } },
      { id: 'MSUB', name: 'sub', eTag: '"e3"', lastModifiedDateTime: '2026-11-01T00:00:00Z', folder: {} },
    ] });
    if (u.pathname === '/v1.0/me/drive/items/MSUB/children') return Response.json({ value: [
      { id: 'M3', name: 'inner.txt', eTag: '"e4"', lastModifiedDateTime: '2026-11-01T00:00:00Z', size: PASTED.length, file: { mimeType: 'text/plain' } },
      { id: 'MSUB', name: 'loops back to itself', eTag: '"e3"', lastModifiedDateTime: '2026-11-01T00:00:00Z', folder: {} },
    ] });
    if (u.pathname === '/v1.0/me/drive/items/M3/content') return new Response(new Uint8Array(PASTED));
    if (u.pathname === '/v1.0/me/drive/items/M1/content') return new Response(new Uint8Array(PASTED));
    if (u.pathname === '/v1.0/me/drive/items/M2/content') return new Response(new Uint8Array(docx));
    if (u.pathname === '/v1.0/me/calendars/MC/calendarView') return Response.json({ value: [{ id: 'ME1', subject: 'Delivery slot', lastModifiedDateTime: 'v1', start: { dateTime: '2026-11-12T09:00:00.0000000' }, end: { dateTime: '2026-11-12T10:00:00.0000000' }, location: { displayName: 'Dock 2' } }] });
    return new Response('nope', { status: 404 });
  });
  const o = { env: ENV, fetch: fetchMock as unknown as typeof fetch, retries: 0 };
  const url = new URL(await startWorkplaceOAuth(a, 'microsoft', 'me@work.example.test', false, ENV));
  expect(url.searchParams.get('scope')).toContain('Files.Read.All');
  expect(url.searchParams.get('scope')).not.toContain('ReadWrite');
  const id = await finishWorkplaceOAuth(a, 'code', url.searchParams.get('state')!, o);
  expect((await listConnections(a.dal))[0]).toMatchObject({ provider: 'microsoft_365', scopes: ['Files.Read.All', 'Calendars.Read'] });
  await setPicks(a, id, { files: [{ id: 'MF', name: 'Folder', kind: 'folder' }], calendars: [{ id: 'MC', name: 'Work' }] });
  const r = await syncAccount(a.dal, id, depsOf(a, { o }));
  expect(r).toMatchObject({ files: 3, events: 1 }); // the subfolder is read too, and a folder that lists itself does not loop
  expect((await versionsOf(a.dal, id, 'M3'))[0]).toMatchObject({ name: 'inner.txt' });
  expect((await versionsOf(a.dal, id, 'M1'))[0]).toMatchObject({ revision: '"e1"', name: 'pasted.txt' });
  const ev = (await listItems(a, { type: 'fact' }, 'all')).find((i) => i.entity_key?.startsWith('event:'));
  expect(ev).toMatchObject({ source_reference: 'calendar_event:microsoft:MC/ME1' });
  expect(ev!.value).toMatchObject({ title: 'Delivery slot', start: '2026-11-12T09:00:00.0000000Z', location: 'Dock 2' });
  expect(seen.filter((p) => p === '/v1.0/me/drive/items/MSUB/children')).toHaveLength(1);
});

test('picking: the admin browses the top level and the calendars; browsing reads no file', async () => {
  const db = await appDb();
  const { actor: a, g, id } = await ready(db);
  g.s.children.root.push({ ...g.s.children.F2[0], id: 'F1x', name: 'Price files', mimeType: 'application/vnd.google-apps.folder' });
  const got = await browse(a, id, { net: g.o });
  expect(got.files.map((f) => [f.name, f.folder])).toEqual([['Price files', true]]);
  expect(got.calendars.map((c) => c.name)).toEqual(['Work', 'Private']);
  expect(await a.dal.find('workplace_files')).toHaveLength(0);
});

test('OAuth: read-only scopes by default, write scopes only when asked, and a mail sign-in cannot finish a files sign-in (or the reverse)', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const g = google();
  const read = new URL(await startWorkplaceOAuth(a, 'google', 'me@work.example.test', false, ENV));
  expect(read.searchParams.get('scope')!.split(' ')).toEqual(['https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/calendar.readonly']);
  expect(read.searchParams.get('redirect_uri')).toBe('https://app.example.test/settings/workplace/oauth/callback');
  expect(read.searchParams.get('code_challenge_method')).toBe('S256');
  const write = new URL(await startWorkplaceOAuth(a, 'google', 'me@work.example.test', true, ENV));
  expect(write.searchParams.get('scope')).toContain('auth/drive.file');
  expect(write.searchParams.get('scope')).toContain('auth/calendar.events');

  const mail = new URL(await startOAuth(a, 'google', 'me@work.example.test', ENV)).searchParams.get('state')!;
  await expect(finishWorkplaceOAuth(a, 'code', mail, g.o)).rejects.toThrow('not valid');
  await expect(finishMailboxOAuth(a, 'code', read.searchParams.get('state')!, g.o)).rejects.toThrow('not valid');
  expect(g.fetchMock).not.toHaveBeenCalled(); // neither reached the provider
  await finishWorkplaceOAuth(a, 'code', read.searchParams.get('state')!, g.o); // the right use still works, and only once
  await expect(finishWorkplaceOAuth(a, 'code', read.searchParams.get('state')!, g.o)).rejects.toThrow('not valid');
});

test('no token appears in the audit log, a page or an error', async () => {
  const db = await appDb();
  const { actor: a, g, id, d } = await ready(db, 'a@x.test', true);
  await syncAccount(a.dal, id, d);
  const ap = await requestWorkplaceWrite(a, id, { kind: 'save_file', filename: 'notes.txt', content: 'hello' }, 'source_document:x');
  expect(JSON.stringify(await a.dal.find('approvals'))).not.toMatch(/ACCESS-TOKEN|REFRESH-TOKEN|gsecret/);
  expect(JSON.stringify(await listAudit(a.dal))).not.toMatch(/ACCESS-TOKEN|REFRESH-TOKEN|gsecret/);
  expect(JSON.stringify(await listWorkplace(a.dal))).not.toMatch(/ACCESS-TOKEN|REFRESH-TOKEN|gsecret/);
  g.fetchMock.mockImplementation(async () => new Response('ACCESS-TOKEN-1 leaked in a body', { status: 500 }));
  await a.dal.update('workplace_accounts', { cursors: {} }, { connection_id: id });
  const r = await syncAccount(a.dal, id, d);
  expect(JSON.stringify(r)).not.toMatch(/ACCESS-TOKEN|REFRESH-TOKEN/);
  expect(ap).toBeTruthy();
});

// --- writes -----------------------------------------------------------------------------------------------------------------------------------------
const recorder = () => { const calls: unknown[][] = []; const net: Net = { async request(...x) { calls.push(x); return { ok: true }; } }; return { net, calls }; };

test('a write cannot be sent until approved, cannot be sent twice, and sends nothing while third_party_send is OFF', async () => {
  const db = await appDb();
  const { actor: a, id, d } = await ready(db, 'a@x.test', true);
  const { net, calls } = recorder();
  const ap = await requestWorkplaceWrite(a, id, { kind: 'save_file', filename: 'notes.txt', content: 'hello', as: 'doc' }, 'source_document:x');
  await expect(applyWorkplaceWrite(a, net, ap, d)).rejects.toThrow('not been approved');
  await approve(a, ap);
  await expect(applyWorkplaceWrite(a, net, ap, d)).rejects.toThrow('switched off'); // third_party_send is OFF
  expect(calls).toEqual([]);
  await setFlag(a.dal, 'third_party_send', true, 'admin');
  await applyWorkplaceWrite(a, net, ap, d);
  expect(calls).toHaveLength(1);
  expect(calls[0].slice(0, 2)).toEqual(['google_workspace', 'save_file']);
  const sent = calls[0][2] as { url: string; init: { method: string; body: string } };
  expect(sent.url).toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart');
  expect(sent.init.body).toContain('application/vnd.google-apps.document');
  await expect(applyWorkplaceWrite(a, net, ap, d)).rejects.toThrow('already sent');
  expect(calls).toHaveLength(1);
  expect((await listAudit(a.dal)).map((e) => e.action)).toContain('workplace.write_sent');
  // an event, and a replacement of a file that was picked
  const ev = await requestWorkplaceWrite(a, id, { kind: 'create_event', calendarId: 'cal1', title: 'Check delivery', start: '2026-11-12T09:00:00Z', end: '2026-11-12T10:00:00Z' }, 'source_document:x');
  await approve(a, ev); await applyWorkplaceWrite(a, net, ev, d);
  expect((calls[1][2] as { url: string }).url).toBe('https://www.googleapis.com/calendar/v3/calendars/cal1/events');
  await expect(requestWorkplaceWrite(a, id, { kind: 'update_file', fileId: 'NOT-PICKED', content: 'x' }, 'source_document:x')).rejects.toThrow('picked');
  await expect(requestWorkplaceWrite(a, id, { kind: 'save_file', filename: '../x', content: 'x' }, 'source_document:x')).rejects.toThrow('without slashes');
});

test('an account connected read-only cannot be written to; an ordinary approval cannot be sent as a write', async () => {
  const db = await appDb();
  const { actor: a, id, d } = await ready(db);
  await expect(requestWorkplaceWrite(a, id, { kind: 'save_file', filename: 'n.txt', content: 'x' }, 'source_document:x')).rejects.toThrow('not allowed');
  const { requestWrite } = await import('../integrations/integrations.ts');
  const odd = await requestWrite(a, 'Something else', { hello: 1 }, 'x');
  await approve(a, odd);
  await setFlag(a.dal, 'third_party_send', true, 'admin');
  await expect(applyWorkplaceWrite(a, recorder().net, odd, d)).rejects.toThrow('No such export');
  expect((await a.dal.find<{ applied_at: unknown }>('approvals', { id: odd }))[0].applied_at).toBeNull(); // the failed send released its claim
});

test('revoking stops reads and writes at once, and clears the stored credentials', async () => {
  const db = await appDb();
  const { actor: a, g, id, d } = await ready(db, 'a@x.test', true);
  const { net, calls } = recorder();
  await setFlag(a.dal, 'third_party_send', true, 'admin');
  const ap = await requestWorkplaceWrite(a, id, { kind: 'save_file', filename: 'notes.txt', content: 'hello' }, 'source_document:x');
  await approve(a, ap);
  await syncAccount(a.dal, id, d);
  const before = g.fetchMock.mock.calls.length;
  await revoke(a, id);
  expect(await getCredentials(a.dal, id, ENV)).toBeNull();
  expect(await syncAccount(a.dal, id, d)).toMatchObject({ files: 0, events: 0, error: 'This account is not connected.' });
  await expect(browse(a, id, { net: g.o })).rejects.toThrow('not connected');
  await expect(applyWorkplaceWrite(a, net, ap, d)).rejects.toThrow('not connected');
  expect(g.fetchMock.mock.calls.length).toBe(before); // no request left the process
  expect(calls).toEqual([]);
  expect((await listWorkplace(a.dal))[0].status).toBe('revoked');
});

test('with NET_MODE=offline a read is refused and nothing leaves the process', async () => {
  const db = await appDb();
  const { actor: a, g, id } = await ready(db);
  const before = g.fetchMock.mock.calls.length;
  const r = await syncAccount(a.dal, id, depsOf(a, { o: { ...g.o, env: { ...ENV, NET_MODE: 'offline', NET_ALLOW_HOSTS: 'mail.example.test' } } }));
  expect(r.error).toContain('Offline mode is on');
  expect(g.fetchMock.mock.calls.length).toBe(before);
});

// --- one more provider, no change to the pipeline -------------------------------------------------------------------------------------------------
test('adding a second FileSource adapter needs no change to the sync, the versions or the pipeline', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const fake: FileSource = {
    async list() { return []; },
    async stat(id) { return { id, name: 'pasted.txt', revision: 'r1', modified: '2026-11-01T00:00:00Z', mime: 'text/plain', folder: false }; },
    async fetch(f) { return { filename: f.name, bytes: PASTED }; },
    async calendars() { return []; },
    async events() { return []; },
    prepare() { throw new Error('read only'); },
  };
  registerAdapter('fake', () => fake);
  try {
    const id = await open(a.dal, a.profileId, 'google_workspace', ['drive.readonly']);
    await putCredentials(a.dal, id, { kind: 'oauth', access_token: 't', refresh_token: 'r', expires_at: Date.now() + 3_600_000 }, ENV);
    await a.dal.insert('workplace_accounts', { connection_id: id, auth: 'fake', username: 'someone', files: [{ id: 'z1', name: 'pasted.txt', kind: 'file' }] });
    const d = { st: storage(), assist: fixtureAssist(a), router: pendingRouter, net: { env: ENV } };
    expect(await syncAccount(a.dal, id, d)).toMatchObject({ files: 1 });
    expect((await versionsOf(a.dal, id, 'z1'))[0]).toMatchObject({ revision: 'r1', provider: 'fake' });
    expect(await syncAccount(a.dal, id, d)).toMatchObject({ files: 0, unchanged: 1 });
  } finally { delete ADAPTERS.fake; }
});

// --- tenants ---------------------------------------------------------------------------------------------------------------------------------------
test('one tenant cannot see, read or write through another tenant\'s account', async () => {
  const db = await appDb();
  const mine = await ready(db, 'a@x.test', true), other = await org(db, 'b@x.test');
  await syncAccount(mine.actor.dal, mine.id, mine.d);
  expect(await listWorkplace(other.actor.dal)).toEqual([]);
  expect(await other.actor.dal.find('workplace_files')).toEqual([]);
  expect(await getCredentials(other.actor.dal, mine.id, ENV)).toBeNull();
  const before = mine.g.fetchMock.mock.calls.length;
  expect((await syncAccount(other.actor.dal, mine.id, depsOf(other.actor, mine.g))).error).toBe('This account is not connected.');
  await expect(browse(other.actor, mine.id, { net: mine.g.o })).rejects.toThrow('not connected');
  await expect(setPicks(other.actor, mine.id, PICKS)).rejects.toThrow('No such account');
  const ap = await requestWorkplaceWrite(mine.actor, mine.id, { kind: 'save_file', filename: 'n.txt', content: 'x' }, 'source_document:x');
  await approve(mine.actor, ap);
  await setFlag(other.actor.dal, 'third_party_send', true, 'admin');
  await expect(applyWorkplaceWrite(other.actor, recorder().net, ap, { net: mine.g.o })).rejects.toThrow();
  expect(mine.g.fetchMock.mock.calls.length).toBe(before);
});

// --- plug and play: suggestions, the relevance filter, and the day-one brief -----------------------------------------------------------------------
import { briefHtml, briefView } from '../web/brief.ts';
import { suggestPicks } from '../integrations/files.ts';
import type { Jev } from '../decisions/jev.ts';

const rf = (id: string, name: string, over: Partial<{ folder: boolean; modified: string; mime: string }> = {}) => ({ id, name, revision: '1', modified: over.modified ?? '2026-11-01T00:00:00Z', mime: over.mime ?? 'text/plain', folder: over.folder ?? false });
const jevFiles = (other: RegExp): Jev => allowPrivacy({ threshold: 0.7, client: { async call(state) {
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: other.test(String((state as { name?: string }).name)) ? 'other' : 'business', confidence: 0.95 } } };
} } });

test('folders and files that look like business work are suggested; old or unrelated ones are not', () => {
  const now = new Date('2026-11-10T00:00:00Z');
  const got = suggestPicks([
    rf('a', 'Price lists 2026', { folder: true }), rf('b', 'Holiday photos', { folder: true }), rf('c', 'supplier_quotes.xlsx'),
    rf('d', 'quotes-2019.xlsx', { modified: '2019-01-01T00:00:00Z' }), rf('e', 'Customer orders', { folder: true, modified: '2018-01-01T00:00:00Z' }), rf('f', 'recipes.docx'),
  ], now);
  expect([...got].sort()).toEqual(['a', 'c', 'e']); // a folder is suggested whatever its age; a file only when recent
});

test('browsing returns the suggestions without reading any file', async () => {
  const db = await appDb();
  const { actor: a, g, id } = await ready(db);
  g.s.children.root.push({ id: 'PF', name: 'Price lists', mimeType: 'application/vnd.google-apps.folder', modifiedTime: '2026-11-01T00:00:00Z', version: '1', body: Buffer.from('') }, { id: 'HF', name: 'Holiday', mimeType: 'application/vnd.google-apps.folder', modifiedTime: '2026-11-01T00:00:00Z', version: '1', body: Buffer.from('') });
  const got = await browse(a, id, { net: g.o });
  expect(got.suggested).toEqual(['PF']);
  expect(g.fetchMock.mock.calls.some((c) => String(c[0]).includes('alt=media') || String(c[0]).includes('/export'))).toBe(false);
});

test('inside a picked folder, media and archives are never read and Jev skips what is not a business document; a file picked by itself is always read', async () => {
  const db = await appDb();
  const { actor: a, g, id } = await ready(db);
  const f = (id: string, name: string, mimeType: string, text = 'item,price\nWIDGET-A,3.8\n'): { id: string; name: string; mimeType: string; modifiedTime: string; version: string; body: Buffer } => ({ id, name, mimeType, modifiedTime: '2026-11-01T00:00:00Z', version: '1', body: Buffer.from(text) });
  g.s.children.F1.push(f('V1', 'holiday.mp4', 'video/mp4', 'x'), f('P1', 'beach party.txt', 'text/plain', 'sun and sand'), f('N1', 'order notes.txt', 'text/plain'));
  const r = await syncAccount(a.dal, id, depsOf(a, g, { jev: jevFiles(/beach/) }));
  expect(r.filtered).toBe(2);
  expect(r.skipped).toEqual(expect.arrayContaining(['holiday.mp4: not a business document', 'beach party.txt: not a business document']));
  expect(await versionsOf(a.dal, id, 'N1')).toHaveLength(1); // business: read
  expect(await versionsOf(a.dal, id, 'P1')).toHaveLength(0);
  expect(g.urls().some((u) => u.includes('V1') && u.includes('alt=media'))).toBe(false); // the video was never even downloaded
  // picked on its own, a file is read whatever Jev thinks of it
  g.s.children.F2[0].name = 'beach.txt';
  await setPicks(a, id, { files: [{ id: 'X2', name: 'beach.txt', kind: 'file' }], calendars: [] });
  const again = await syncAccount(a.dal, id, depsOf(a, g, { jev: jevFiles(/.*/) }));
  expect(again).toMatchObject({ files: 1, filtered: 0 });
});

test('with Jev down, a file in a picked folder is still read (a person picked the folder); only media and archives are skipped', async () => {
  const db = await appDb();
  const { actor: a, g, id } = await ready(db);
  g.s.children.F1.push({ id: 'P1', name: 'beach party.txt', mimeType: 'text/plain', modifiedTime: '2026-11-01T00:00:00Z', version: '1', body: Buffer.from('sun') }, { id: 'Z1', name: 'backup.zip', mimeType: 'application/zip', modifiedTime: '2026-11-01T00:00:00Z', version: '1', body: Buffer.from('z') });
  const down: Jev = { threshold: 0.7, client: { async call() { throw new Error('connect ETIMEDOUT'); } } };
  const r = await syncAccount(a.dal, id, depsOf(a, g, { jev: down }));
  expect(await versionsOf(a.dal, id, 'P1')).toHaveLength(1);
  expect(await versionsOf(a.dal, id, 'Z1')).toHaveLength(0);
  expect(r.filtered).toBe(1);
});

test('the day-one brief counts what was really read, is for admins only, and says nothing before anything is connected', async () => {
  const db = await appDb();
  const bare = await org(db, 'none@x.test');
  expect(await briefView(bare.actor)).toBeNull(); // nothing connected
  const { actor: a, id, d } = await ready(db, 'a@x.test');
  expect(await briefView(a)).toMatchObject({ files: { read: 0, folders: 1 }, events: 0 });
  await syncAccount(a.dal, id, d);
  const b = (await briefView(a))!;
  expect(b).toMatchObject({ files: { read: 2, folders: 1 }, events: 1 });
  expect(b.spend.limit).toBeGreaterThanOrEqual(0); // 0 = no limit
  const html = briefHtml({ lang: 'en', path: '/inbox' }, b);
  expect(html).toContain('2 files read from the folders you picked.');
  expect(html).toContain('1 calendar events read.');
  expect(html).not.toMatch(/undefined|\[object|NaN/);
});

// --- one sign-in for mail, files and calendar ---------------------------------------------------------------------------------------------------
import { finishConnectOAuth, startConnectOAuth } from '../integrations/files.ts';
import { listMailboxes } from '../integrations/mailbox.ts';

test('Google: one sign-in asks for mail, files and calendar together and makes both connections, each revocable alone', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const g = google();
  const url = new URL(await startConnectOAuth(a, 'google', 'me@work.example.test', ENV));
  const scope = url.searchParams.get('scope')!;
  for (const s of ['https://mail.google.com/', 'drive.readonly', 'calendar.readonly']) expect(scope).toContain(s);
  expect(scope).not.toContain('drive.file'); // read only: saving back is a separate choice
  expect(url.searchParams.get('redirect_uri')).toBe('https://app.example.test/settings/connect/oauth/callback');
  const state = url.searchParams.get('state')!;
  // a state made for one sign-in cannot be used for another
  await expect(finishMailboxOAuth(a, 'code', state, g.o)).rejects.toThrow('not valid');
  await expect(finishWorkplaceOAuth(a, 'code', state, g.o)).rejects.toThrow('not valid');
  const got = await finishConnectOAuth(a, 'code', state, g.o);
  expect((await listMailboxes(a.dal)).map((m) => [m.connection_id, m.username, m.status])).toEqual([[got.mailbox, 'me@work.example.test', 'connected']]);
  expect((await listWorkplace(a.dal)).map((w) => [w.connection_id, w.status, w.canWrite])).toEqual([[got.files, 'connected', false]]);
  await expect(finishConnectOAuth(a, 'code', state, g.o)).rejects.toThrow('not valid'); // works once
  // each connection has its own sealed copy, and revoking one leaves the other working
  expect(await getCredentials(a.dal, got.mailbox, ENV)).toMatchObject({ refresh_token: 'REFRESH-TOKEN-1' });
  expect(await getCredentials(a.dal, got.files, ENV)).toMatchObject({ refresh_token: 'REFRESH-TOKEN-1' });
  await revoke(a, got.files);
  expect((await listMailboxes(a.dal))[0].status).toBe('connected');
  expect((await listWorkplace(a.dal))[0].status).toBe('revoked');
  expect((await listAudit(a.dal)).map((e) => e.action)).toEqual(expect.arrayContaining(['connect.oauth_started', 'connect.completed']));
  expect(JSON.stringify(await listAudit(a.dal))).not.toMatch(/ACCESS-TOKEN-1|REFRESH-TOKEN-1/);
});

test('Microsoft: the one sign-in starts both connections with an expired token, and each asks for its own service when first used', async () => {
  const db = await appDb();
  const { actor: a } = await org(db);
  const bodies: string[] = [];
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.hostname === 'login.microsoftonline.com') { bodies.push(String(init?.body)); return Response.json({ access_token: 'MS-ACCESS', refresh_token: 'MS-REFRESH', expires_in: 3600 }); }
    if (u.pathname === '/v1.0/me/drive/root/children') return Response.json({ value: [] });
    return Response.json({ value: [] });
  });
  const o = { env: ENV, fetch: f as unknown as typeof fetch, retries: 0 };
  const url = new URL(await startConnectOAuth(a, 'microsoft', 'me@work.example.test', ENV));
  const scope = url.searchParams.get('scope')!;
  for (const s of ['IMAP.AccessAsUser.All', 'Files.Read.All', 'Calendars.Read', 'offline_access']) expect(scope).toContain(s);
  const got = await finishConnectOAuth(a, 'code', url.searchParams.get('state')!, o);
  expect((await getCredentials(a.dal, got.files, ENV))).toMatchObject({ expires_at: 0 });
  expect((await getCredentials(a.dal, got.mailbox, ENV))).toMatchObject({ expires_at: 0 });
  await browse(a, got.files, { net: o }); // first use of the files side: it asks for a token for files, not for mail
  const refreshBody = new URLSearchParams(bodies.at(-1));
  expect(refreshBody.get('grant_type')).toBe('refresh_token');
  expect(refreshBody.get('scope')).toContain('Files.Read.All');
  expect(refreshBody.get('scope')).not.toContain('IMAP');
});

test('a helper only prepares a calendar card; "Do it" puts it in the calendar once, and only with sending on', async () => {
  const db = await appDb();
  const { actor: a, id, d } = await ready(db, 'a@x.test', true);
  const { net, calls } = recorder();
  const ap = await proposeCalendarEvent(a, { title: 'Check delivery', start: '2026-11-20T09:00:00Z', end: '2026-11-20T10:00:00Z' }, 'agent_task:t1');
  expect(calls).toEqual([]); // preparing sends nothing
  setWorkplaceNet(net, d);
  try {
    await approve(a, ap); // sending is off: approved, but nothing goes out, and it says so in the audit log
    expect(calls).toEqual([]);
    expect((await listAudit(a.dal)).map((e) => e.action)).toContain('workplace.write_failed');
    await setFlag(a.dal, 'third_party_send', true, 'admin');
    const ap2 = await proposeCalendarEvent(a, { title: 'Call', start: '2026-11-21T09:00:00Z', end: '2026-11-21T09:30:00Z' }, 'agent_task:t2');
    await approve(a, ap2);
    expect(calls).toHaveLength(1);
    expect((calls[0][2] as { url: string }).url).toContain('/calendars/cal1/events');
    await expect(applyWorkplaceWrite(a, net, ap2)).rejects.toThrow('already sent');
  } finally { setWorkplaceNet(null); }
  expect(id).toBeTruthy();
});
