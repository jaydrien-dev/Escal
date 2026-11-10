import { connectorOf } from '../workflows/places.ts';
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { WEB_MAX_BYTES, WEB_MAX_HOPS, WEB_MIN_INTERVAL_MS } from '../config/asks.ts';
import type { Jev } from '../decisions/jev.ts';
import type { Storage } from '../extraction/extract.ts';
import { uploadDocument } from '../memory/memory.ts';
import type { Executors } from '../workflows/engine.ts';
import { connect } from './integrations.ts';
import { netFetch, type FetchOpts } from './net.ts';

// The page reader (Session 13E, spec D31, founder 6 Nov 2026). It reads public web pages that need NO login, from an allow-list the
// admin keeps, in the cloud. It holds no credentials and no cookies, only ever sends a plain GET, never fills or submits a form, and
// refuses anything that points inside the platform's own network. Each read is stored as a snapshot (a text source document that
// starts with the address and the time), so every value taken from it cites a real, openable source. A page that wants a sign-in is
// not read: the site is marked, and steps that need it are done by a person (Session 13D).

export interface Site { id: string; host: string; active: boolean; needs_person: boolean; last_read_at: Date | string | null; last_error: string | null }
export interface WebDeps {
  st: Storage; jev: Jev; fetch?: FetchOpts['fetch']; env?: FetchOpts['env']; resolve?: (host: string) => Promise<string[]>; now?: () => number;
}
export type PageResult = { status: 'read'; documentId: string; text: string } | { status: 'needs_person'; reason: string };

const fail = (m: string): never => { throw new AccountError(m); };
const lastRead = new Map<string, number>(); // ponytail: in one process; move to the database when there is more than one server

export const normaliseHost = (raw: string): string => {
  const h = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '');
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/.test(h) || isIP(h) || h === 'localhost' || /\.(local|internal|localhost)$/.test(h)) fail('Enter the address of a public website, such as prices.example.com.');
  return h;
};

// --- The allow-list (admin only, audited) ---------------------------------------------------------------------------------------------

export async function addSite(a: Actor, raw: string): Promise<string> {
  await requireAdmin(a);
  const host = normaliseHost(raw);
  const [have] = await a.dal.find<Site>('web_sites', { host });
  if (have?.active) return have.id;
  let id = have?.id;
  if (have) await a.dal.update('web_sites', { active: true, needs_person: false }, { id: have.id });
  else { id = randomUUID(); await a.dal.insert('web_sites', { id, host, added_by: a.profileId }); }
  if (!(await a.dal.find('integration_connections', { provider: 'web_page', status: 'connected' })).length) await connect(a, 'web_page');
  await appendAudit(a.dal, { actor: a.profileId, action: 'webpage.site_added', entity: `web_site:${id}`, after: { host } });
  return id!;
}

export async function removeSite(a: Actor, id: string): Promise<void> {
  await requireAdmin(a);
  if (!(await a.dal.update('web_sites', { active: false }, { id, active: true }))) fail('No such site.');
  await appendAudit(a.dal, { actor: a.profileId, action: 'webpage.site_removed', entity: `web_site:${id}` });
}

export const listSites = (a: Actor) => a.dal.find<Site>('web_sites').then((xs) => xs.filter((x) => x.active));

// --- Safe fetching --------------------------------------------------------------------------------------------------------------------

// Loopback, private, link-local (which includes the cloud metadata address), carrier-grade NAT, multicast and unspecified addresses.
export function isPrivateAddress(ip: string): boolean {
  const v6 = ip.toLowerCase();
  if (isIP(ip) === 6) {
    const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith('ff');
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

// The address must be public for every address it resolves to. ponytail: this checks the name once; pin the checked address in the
// connection (a custom dispatcher) if DNS rebinding becomes a real concern.
async function checkPublic(host: string, d: WebDeps): Promise<void> {
  if (isIP(host)) { if (isPrivateAddress(host)) fail('That address is inside a private network, so it is not read.'); return; }
  const ips = await (d.resolve ?? (async (h: string) => (await lookup(h, { all: true })).map((x) => x.address)))(host).catch(() => fail('That site could not be found.'));
  if (!ips.length || ips.some(isPrivateAddress)) fail('That address is inside a private network, so it is not read.');
}

const LOGIN_PATH = /\/(log-?in|sign-?in|signin|auth|sso|account\/login)\b/i;
const PASSWORD_FIELD = /<input\b[^>]*\btype\s*=\s*["']?password/i;

// Plain text, one block per line so a value can cite "line N". No scripts, no styles, no links followed.
export function htmlToText(html: string): { title: string; lines: string[] } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  const body = html.replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|br|table|section|article|ul|ol)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ');
  const dec = (s: string) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  return { title: dec(title).replace(/\s+/g, ' ').trim(), lines: dec(body).split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean) };
}

async function readCapped(r: Response): Promise<Buffer> {
  const chunks: Buffer[] = []; let size = 0;
  const reader = r.body?.getReader();
  if (!reader) return Buffer.from(await r.text());
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > WEB_MAX_BYTES) { await reader.cancel(); fail('That page is too large to read.'); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function readPage(a: Actor, d: WebDeps, site: string, path = '/', o: { open?: boolean } = {}): Promise<PageResult> {
  if (!(await a.dal.find('integration_connections', { provider: 'web_page', status: 'connected' })).length) fail('Reading public pages is not switched on.');
  let host = normaliseHost(site);
  if (!/^\/[A-Za-z0-9._~\-/%]*(\?[A-Za-z0-9._~\-/%=&]*)?$/.test(path)) fail('That page address is not allowed.');
  // The Research and Builder helpers have a browser of their own: with the admin's permission (Settings) it may read any public page, not only listed ones. Every other protection stays.
  const open = !!o.open && (((await getOrganisation(a))?.settings ?? {}) as { open_web?: boolean }).open_web === true;
  const allowed = new Set((await listSites(a)).map((s) => s.host));
  let url = `https://${host}${path}`;
  const now = d.now ?? Date.now;
  for (let hop = 0; hop <= WEB_MAX_HOPS; hop++) {
    const u = new URL(url);
    host = u.hostname;
    if (u.protocol !== 'https:') fail('Only secure (https) pages are read.');
    if (!open && !allowed.has(host)) fail('That site is not on your list of sites the platform may read.');
    await checkPublic(host, d);
    if (now() - (lastRead.get(`${a.dal.tenantId}:${host}`) ?? 0) < WEB_MIN_INTERVAL_MS) fail('That site was just read. Try again in a moment.');
    lastRead.set(`${a.dal.tenantId}:${host}`, now());
    // A plain GET: no cookies, no credentials, no body. Redirects are followed by hand so every hop is checked again.
    const res = await netFetch(u.toString(), { method: 'GET', redirect: 'manual', headers: { accept: 'text/html,text/plain,application/pdf', 'user-agent': 'EscalPageReader/0.1' } }, { fetch: d.fetch, env: d.env, retries: 1, timeoutMs: 10_000 });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      if (!next) return fail('That page moved and did not say where.');
      const target = new URL(next, u);
      if (LOGIN_PATH.test(target.pathname)) return signInWall(a, host);
      url = target.toString();
      continue;
    }
    if (!res.ok) fail(`${host} answered ${res.status}.`);
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!['text/html', 'text/plain', 'application/pdf'].includes(type)) fail('That is not a page of text.');
    const bytes = await readCapped(res);
    let text: string, file: Buffer, name: string;
    if (type === 'application/pdf') { file = bytes; text = ''; name = `web-${host}-${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.pdf`; }
    else {
      const html = bytes.toString('utf8');
      if (PASSWORD_FIELD.test(html)) return signInWall(a, host);
      const parsed = type === 'text/html' ? htmlToText(html) : { title: '', lines: html.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) };
      text = [`Address: ${u.origin}${u.pathname}`, `Read: ${new Date(now()).toISOString()}`, `Title: ${parsed.title}`, '', ...parsed.lines].join('\n');
      file = Buffer.from(text, 'utf8'); name = `web-${host}-${createHash('sha256').update(text).digest('hex').slice(0, 8)}.txt`;
    }
    const doc = await uploadDocument(a, d.st, d.jev, { filename: name, bytes: file }); // the snapshot is the original; the privacy rules apply as for any file
    await a.dal.update('web_sites', { last_read_at: new Date(now()).toISOString(), last_error: null }, { host });
    await appendAudit(a.dal, { actor: a.profileId, action: 'webpage.read', entity: `web_site:${host}`, after: { host, path: u.pathname, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, ...(doc.documentId ? { source: `source_document:${doc.documentId}` } : {}) });
    return { status: 'read', documentId: doc.documentId, text };
  }
  return fail('That page sent the reader around too many times.');
}

async function signInWall(a: Actor, host: string): Promise<PageResult> {
  await a.dal.update('web_sites', { needs_person: true, last_error: 'This site wants a sign-in, so a person has to do this step.' }, { host });
  await appendAudit(a.dal, { actor: a.profileId, action: 'webpage.sign_in_wall', entity: `web_site:${host}`, after: { host } });
  return { status: 'needs_person', reason: 'This site wants a sign-in, so a person has to do this step.' };
}

// A `lookup` step with connector web_page and settings { site, path }. A page that needs a person stops the run for one, as any step does.
export const webPageExecutor = (a: Actor, d: WebDeps): NonNullable<Executors['lookup']> => async ({ step }) => {
  if (connectorOf(step) !== 'web_page') throw new Error('this kind of step is not connected yet');
  const p = (step.params ?? {}) as { site?: string; path?: string };
  const r = await readPage(a, d, String(p.site ?? ''), p.path ?? '/', { open: (step as { agents?: string[] }).agents?.some((x) => x === 'research' || x === 'builder') });
  if (r.status === 'needs_person') throw new Error(r.reason);
  return { output: { source: `source_document:${r.documentId}`, text: r.text.slice(0, 4000) } };
};

// Admin only, audited. Lets the Research and Builder helpers read any public page (still https, never a private address, no logins, no forms).
export async function setOpenWeb(a: Actor, on: boolean): Promise<void> {
  await requireAdmin(a);
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, open_web: on } });
  if (on && !(await a.dal.find('integration_connections', { provider: 'web_page', status: 'connected' })).length) await connect(a, 'web_page');
}
