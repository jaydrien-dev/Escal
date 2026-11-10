import { expect, test, vi } from 'vitest';
import { listAudit } from '../audit/audit.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import type { Assist } from '../extraction/extract.ts';
import { processPending } from '../ingestion/pipeline.ts';
import { addSite, isPrivateAddress, listSites, normaliseHost, readPage, removeSite, setOpenWeb, webPageExecutor, type WebDeps } from '../integrations/webpage.ts';
import { applyExecution } from '../workflows/execution.ts';
import type { Definition } from '../workflows/definition.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

const HOST = 'prices.example.test';
const PAGE = `<html><head><title>Price list</title><style>.x{color:red}</style><script>var secret = 1;</script></head><body>
<h1>Price list</h1><p>Widget A: USD 4.20</p><p>Widget B: USD 5.00</p></body></html>`;

// A fake web: what each address answers. Records every request, so what was sent (and what was never sent) can be checked.
type Reply = { status?: number; type?: string; body?: string; location?: string };
function web(pages: Record<string, Reply>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const r = pages[String(url)];
    if (!r) return new Response('not found', { status: 404 });
    return new Response(r.body ?? '', { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'text/html', ...(r.location ? { location: r.location } : {}) } });
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

const allowed = (): Jev => allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'general', confidence: 0.95 } } }) } });
async function setup(pages: Record<string, Reply>, over: Partial<WebDeps> = {}) {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const w = web(pages);
  let clock = 1_800_000_000_000;
  const deps: WebDeps = { st: storage(), jev: allowed(), fetch: w.fetchFn, env: {}, resolve: async () => ['93.184.216.34'], now: () => clock, ...over };
  await addSite(admin, HOST);
  return { db, admin, w, deps, tick: (ms: number) => { clock += ms; } };
}

test('a public page is read, stored as a snapshot, and its values cite the address and a snapshot line', async () => {
  const s = await setup({ [`https://${HOST}/list`]: { body: PAGE } });
  const r = await readPage(s.admin, s.deps, HOST, '/list');
  if (r.status !== 'read') throw new Error('not read');
  expect(r.text.split('\n').slice(0, 3)).toEqual([`Address: https://${HOST}/list`, 'Read: 2027-01-15T08:00:00.000Z', 'Title: Price list']);
  expect(r.text).toContain('Widget A: USD 4.20');
  expect(r.text).not.toContain('secret'); // scripts and styles are dropped
  const [doc] = await s.admin.dal.find<{ id: string; type: string; filename: string }>('source_documents');
  expect(doc).toMatchObject({ id: r.documentId, type: 'text' });
  expect(doc.filename).toMatch(/^web-prices\.example\.test-[0-9a-f]{8}\.txt$/);
  expect(s.w.calls).toHaveLength(1);
  expect(s.w.calls[0].init.method).toBe('GET');

  // extraction runs on the snapshot with the existing pipeline; each value cites a line of it
  const assist: Assist = { model: 'stub', promptVersion: 'stub', async extract(req) {
    const line = req.text!.split('\n').find((l) => l.includes('Widget A'))!.split(':')[0];
    return [{ item: { value: 'Widget A', location: `line ${line}` }, value: { value: 4.2, location: `line ${line}` }, currency: { value: 'USD', location: `line ${line}` } }];
  } };
  expect(await processPending(s.admin, s.deps.st, assist)).toEqual({ extracted: 1, failed: 0 });
  const [row] = await s.admin.dal.find<{ extracted_content: { records: { fields: Record<string, { source: { document_id: string; location: string } }> }[] } }>('source_documents', { id: r.documentId });
  const fields = row.extracted_content.records[0].fields;
  expect(Object.values(fields).every((f) => f.source.document_id === r.documentId && /^line \d+$/.test(f.source.location))).toBe(true);
  const audit = (await listAudit(s.admin.dal) as { action: string; after: { host: string; sha256: string } }[]).find((e) => e.action === 'webpage.read')!;
  expect(audit.after).toMatchObject({ host: HOST }); // and the read is in the log with the page's fingerprint
  expect(audit.after.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect((await listSites(s.admin))[0].host).toBe(HOST);
});

test('only listed public https sites are read: off-list, private, loopback, metadata, other schemes and redirects off the list are all refused', async () => {
  const s = await setup({
    [`https://${HOST}/go`]: { status: 302, location: 'https://evil.example.test/steal' },
    [`https://${HOST}/inside`]: { status: 302, location: 'http://169.254.169.254/latest/meta-data' },
    [`https://${HOST}/list`]: { body: PAGE },
  });
  const refuse = async (site: string, path: string, why: RegExp, deps = s.deps) => { await expect(readPage(s.admin, deps, site, path)).rejects.toThrow(why); };
  await refuse('other.example.test', '/', /not on your list/);
  await refuse(HOST, '/go', /not on your list/); // a redirect off the list
  s.tick(5000);
  await refuse(HOST, '/inside', /secure|private|not on your list/); // a redirect to the metadata address
  expect(s.w.calls.map((c) => c.url)).not.toContain('http://169.254.169.254/latest/meta-data');
  expect(s.w.calls.map((c) => new URL(c.url).hostname)).not.toContain('evil.example.test');
  s.tick(5000);
  await refuse(HOST, '/list', /private network/, { ...s.deps, resolve: async () => ['10.0.0.5'] }); // the name points inside
  s.tick(5000);
  await refuse(HOST, '/list', /private network/, { ...s.deps, resolve: async () => ['93.184.216.34', '127.0.0.1'] });
  await refuse(HOST, '/a b', /not allowed/); // an odd path
  await refuse(HOST, 'list', /not allowed/);
  for (const bad of ['localhost', '127.0.0.1', '169.254.169.254', '10.0.0.1', 'printer.local', 'http://localhost:8080/x', 'nodots']) await expect(addSite(s.admin, bad)).rejects.toThrow(/public website/);
  expect(['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0'].every(isPrivateAddress)).toBe(true);
  expect(['93.184.216.34', '8.8.8.8', '2606:4700::1111'].some(isPrivateAddress)).toBe(false);
  expect(normaliseHost('https://Prices.Example.com/list?x=1')).toBe('prices.example.com');
  const before = s.w.calls.length;
  await refuse('other.example.test', '/', /not on your list/);
  expect(s.w.calls).toHaveLength(before); // nothing refused ever left
});

test('a page that wants a sign-in is not read: the site is marked, the step becomes a person\'s, and the reader never submits a form or keeps a login', async () => {
  const s = await setup({
    [`https://${HOST}/members`]: { body: '<form method="post" action="/login"><input name="user"><input type="password" name="pw"></form>' },
    [`https://${HOST}/area`]: { status: 302, location: '/account/login?next=/area' },
    [`https://${HOST}/list`]: { body: PAGE },
  });
  expect(await readPage(s.admin, s.deps, HOST, '/members')).toMatchObject({ status: 'needs_person', reason: expect.stringContaining('sign-in') });
  s.tick(5000);
  expect(await readPage(s.admin, s.deps, HOST, '/area')).toMatchObject({ status: 'needs_person' });
  expect((await listSites(s.admin))[0]).toMatchObject({ needs_person: true });
  expect(await s.admin.dal.find('source_documents')).toHaveLength(0); // nothing stored from a sign-in page

  // the step that reads this site is a person's from now on
  const d: Definition = { name: 'Read prices', summary: 'Read a price list.', trigger: { type: 'manual', label: 'You start it' }, steps: [{ id: 's1', type: 'lookup', label: 'Read the price list', connector: 'web_page', params: { site: HOST, path: '/list' } }] };
  const jev = allowed();
  expect((await applyExecution(s.admin, jev, d)).steps[0].execution).toBe('assisted');
  // in a run, the executor stops the step for a person with the plain reason
  s.tick(5000);
  await expect(webPageExecutor(s.admin, s.deps)({ step: { ...d.steps[0], params: { site: HOST, path: '/members' } } } as never)).rejects.toThrow('sign-in');

  // every request was a plain GET with no cookie, no login and no body
  s.tick(5000);
  await readPage(s.admin, s.deps, HOST, '/list');
  for (const c of s.w.calls) {
    const h = Object.keys((c.init.headers ?? {}) as object).map((k) => k.toLowerCase());
    expect(c.init.method).toBe('GET');
    expect(c.init.body).toBeUndefined();
    expect(h.filter((k) => /cookie|authorization|credential/.test(k))).toEqual([]);
  }
  const cols = (await s.db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'web_sites'`)).rows.map((r) => r.column_name);
  expect(cols.filter((c) => /cookie|password|credential|token|secret/.test(c))).toEqual([]); // nothing to hold a login in
});

test('offline mode refuses every read, and size and rate limits hold', async () => {
  const big = 'x'.repeat(1_100_000);
  const s = await setup({ [`https://${HOST}/list`]: { body: PAGE }, [`https://${HOST}/big`]: { body: big }, [`https://${HOST}/doc`]: { type: 'application/zip', body: 'PK' } });
  await expect(readPage(s.admin, { ...s.deps, env: { NET_MODE: 'offline' } }, HOST, '/list')).rejects.toThrow('Offline mode is on');
  expect(s.w.calls).toHaveLength(0);

  s.tick(5000);
  await readPage(s.admin, s.deps, HOST, '/list');
  await expect(readPage(s.admin, s.deps, HOST, '/list')).rejects.toThrow('just read'); // the same site again straight away
  s.tick(2500);
  await expect(readPage(s.admin, s.deps, HOST, '/big')).rejects.toThrow('too large');
  s.tick(2500);
  await expect(readPage(s.admin, s.deps, HOST, '/doc')).rejects.toThrow('not a page of text');
  s.tick(2500);
  expect((await readPage(s.admin, s.deps, HOST, '/list')).status).toBe('read'); // and fine again after the gap
});

test('a snapshot the privacy rules keep out makes no memory item; the original is still stored', async () => {
  const keep: Jev = { threshold: 0.7, client: { call: async (_s, qs) => {
    const q = qs.q as JevQuestion, keys = q.type === 'choice' ? Object.keys(q.criteria) : [];
    return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: keys.includes('allowed') ? 'bank' : 'general', confidence: 0.95 } } };
  } } };
  const s = await setup({ [`https://${HOST}/list`]: { body: PAGE } }, { jev: keep });
  const r = await readPage(s.admin, s.deps, HOST, '/list');
  expect(r).toMatchObject({ status: 'read', documentId: expect.any(String) });
  expect(await s.admin.dal.find('source_documents')).toHaveLength(1);
  expect(await s.admin.dal.find('memory_items')).toEqual([]); // nothing in memory
});

test('only an admin manages the list, and one organisation never sees or reads through another\'s', async () => {
  const s = await setup({ [`https://${HOST}/list`]: { body: PAGE } });
  const e = await addMember(s.db, s.admin, 'e@x.test', 'employee');
  const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
  await expect(addSite(emp, 'news.example.test')).rejects.toThrow(/admin/);
  const other = await org(s.db, 'b@y.test');
  expect(await listSites(other.actor)).toEqual([]);
  await expect(readPage(other.actor, s.deps, HOST, '/list')).rejects.toThrow('not switched on'); // no connection for them
  await addSite(other.actor, 'news.example.test');
  await expect(readPage(other.actor, s.deps, HOST, '/list')).rejects.toThrow('not on your list'); // and their list is their own
  await removeSite(s.admin, (await listSites(s.admin))[0].id);
  await expect(readPage(s.admin, s.deps, HOST, '/list')).rejects.toThrow('not on your list');
  expect(vi.isMockFunction(fetch)).toBe(false);
});

test('the Research and Builder browser may read any public page when an admin allows it; other helpers stay on the list; every other protection stays', async () => {
  const s = await setup({ [`https://${HOST}/list`]: { body: PAGE }, 'https://news.example.test/today': { body: '<html><title>News</title><p>Prices rose.</p></html>' } });
  const step = (agents: string[], site: string) => ({ step: { id: 's1', type: 'lookup', label: 'Read it', connector: 'web_page', agents, params: { site, path: '/today' } } }) as never;
  const run = (agents: string[], site = 'news.example.test') => webPageExecutor(s.admin, s.deps)(step(agents, site));

  await expect(run(['research'])).rejects.toThrow('not on your list'); // switched off: the list applies to everyone
  await setOpenWeb(s.admin, true);
  s.tick(5000);
  const out = await run(['research']);
  expect(out.output).toMatchObject({ text: expect.stringContaining('Prices rose.'), source: expect.stringMatching(/^source_document:/) }); // read, stored as a snapshot
  s.tick(5000);
  expect((await run(['builder'])).output).toBeDefined(); // the Builder has the same browser
  s.tick(5000);
  await expect(run(['sales'])).rejects.toThrow('not on your list'); // other helpers stay on the list
  s.tick(5000);
  const privateName: WebDeps = { ...s.deps, resolve: async () => ['10.0.0.9'] };
  await expect(webPageExecutor(s.admin, privateName)(step(['research'], 'intranet.example.test'))).rejects.toThrow('private network'); // never inside the network
  s.tick(5000);
  await expect(readPage(s.admin, { ...s.deps, env: { NET_MODE: 'offline' } }, 'news.example.test', '/today', { open: true })).rejects.toThrow('Offline mode is on');

  const e = await addMember(s.db, s.admin, 'e@x.test', 'employee');
  const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
  await expect(setOpenWeb(emp, false)).rejects.toThrow(/admin/);
  await setOpenWeb(s.admin, false);
  s.tick(5000);
  await expect(run(['research'])).rejects.toThrow('not on your list'); // and it can be switched off again
});
