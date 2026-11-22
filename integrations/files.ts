import { proposePricesAll } from '../extraction/priceproposal.ts';
import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { onApproved } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { CALENDAR_WINDOW_DAYS, WORKPLACE_CURSOR_KEEP_DAYS, WORKPLACE_LOOKBACK_DAYS, WORKPLACE_MAX_FILE_BYTES } from '../config/asks.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import type { Assist, Storage } from '../extraction/extract.ts';
import { receive, type Router } from '../ingestion/pipeline.ts';
import { addItem } from '../memory/memory.ts';
import { listTenantIds, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { allPaused } from '../agents/core.ts';
import { callOut, open, requestWrite, sendApproved, type Net, type Provider } from './integrations.ts';
import { baseUrl, netFetch, type FetchOpts } from './net.ts';
import { OAUTH, redeem, refresh, scopeOf, startOAuth, WORKPLACE, type OAuthProvider } from './oauth.ts';
import { create as createMailbox } from './mailbox.ts';
import { getCredentials, putCredentials, seal, type Credentials } from './secrets.ts';

// Workplace files and calendar (Session 13B). Everything here is READ unless it goes through an approval first. The admin picks specific
// files, folders and calendars (never a whole drive). A provider is one small adapter behind `FileSource`; the sync, the versions, the
// calendar and the writes below do not know which provider they are talking to, so another adapter needs no change here.

export interface RemoteFile { id: string; name: string; revision: string; modified: string; mime: string; size?: number; folder: boolean }
export interface RemoteCalendar { id: string; name: string }
export interface RemoteEvent { id: string; calendarId: string; version: string; title: string; start: string; end: string; location?: string }
export type WorkplaceWrite =
  | { kind: 'save_file'; filename: string; content: string; as?: 'file' | 'doc' | 'sheet' } // doc and sheet become native documents where the provider has them
  | { kind: 'update_file'; fileId: string; content: string }
  | { kind: 'create_event'; calendarId: string; title: string; start: string; end: string; location?: string };
export interface PreparedWrite { scope: string; op: string; url: string; init: RequestInit }

export interface FileSource {
  list(folderId: string | null): Promise<RemoteFile[]>; // what is directly inside a folder (null = the top)
  stat(id: string): Promise<RemoteFile>;
  fetch(f: RemoteFile): Promise<{ filename: string; bytes: Buffer }>; // native documents are exported to text, a spreadsheet or a PDF
  calendars(): Promise<RemoteCalendar[]>;
  events(calendarId: string, from: Date, to: Date): Promise<RemoteEvent[]>;
  prepare(w: WorkplaceWrite): PreparedWrite; // the request for an approved write; the only place a token meets a write
}
export type Adapter = (token: string, o: FetchOpts) => FileSource;
export type Picked = { id: string; name: string; kind: 'file' | 'folder' };

const fail = (m: string): never => { throw new AccountError(m); };
const enc = encodeURIComponent;
const SKIP = 'This kind of file cannot be read.';
// A picked folder reads its subfolders too (founder, 10 Nov 2026), down to MAX_DEPTH levels, at most MAX_PER_FOLDER files and MAX_FOLDERS folders per
// sync (ponytail: a very large tree is read in part; the rest waits for the next sync, or pick a subfolder).
const MAX_PER_FOLDER = 200, MAX_DEPTH = 5, MAX_FOLDERS = 50;

// --- Adapters ------------------------------------------------------------------------------------------------------------------------------

async function json<T>(url: string, token: string, o: FetchOpts, headers: Record<string, string> = {}): Promise<T> {
  const r = await netFetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...headers } }, o);
  if (!r.ok) fail(`${new URL(url).hostname} answered ${r.status}.`);
  return r.json() as Promise<T>;
}
async function bytes(url: string, token: string, o: FetchOpts): Promise<Buffer> {
  const r = await netFetch(url, { headers: { authorization: `Bearer ${token}` } }, o);
  if (!r.ok) fail(`${new URL(url).hostname} answered ${r.status}.`);
  return Buffer.from(await r.arrayBuffer());
}
const auth = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...extra });
const safe = (id: string, re: RegExp) => (re.test(id) ? id : fail('That file or calendar address is not valid.'));
const GID = /^[A-Za-z0-9_-]{1,200}$/, GCAL = /^[A-Za-z0-9_.@%+-]{1,200}$/;
const ext = (n: string) => n.toLowerCase().split('.').pop() ?? '';
const mimeOf = (n: string) => (ext(n) === 'csv' ? 'text/csv' : 'text/plain');

const GAPPS = 'application/vnd.google-apps.';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const googleSource: Adapter = (token, o) => {
  const base = baseUrl('GOOGLE_API_BASE', 'https://www.googleapis.com', o.env);
  const F = 'id,name,mimeType,modifiedTime,version,size';
  type GF = { id: string; name: string; mimeType: string; modifiedTime: string; version?: string | number; size?: string };
  const map = (f: GF): RemoteFile => ({ id: f.id, name: f.name, revision: String(f.version ?? f.modifiedTime), modified: f.modifiedTime, mime: f.mimeType, size: f.size ? Number(f.size) : undefined, folder: f.mimeType === `${GAPPS}folder` });
  return {
    async list(folder) {
      const q = `'${folder ? safe(folder, GID) : 'root'}' in parents and trashed=false`;
      const j = await json<{ files?: GF[] }>(`${base}/drive/v3/files?${new URLSearchParams({ q, fields: `files(${F})`, pageSize: String(MAX_PER_FOLDER) })}`, token, o);
      return (j.files ?? []).map(map);
    },
    async stat(id) { return map(await json(`${base}/drive/v3/files/${enc(safe(id, GID))}?fields=${F}`, token, o)); },
    async fetch(f) {
      const id = enc(safe(f.id, GID));
      if (f.mime === `${GAPPS}document`) return { filename: `${f.name}.txt`, bytes: await bytes(`${base}/drive/v3/files/${id}/export?mimeType=text/plain`, token, o) };
      if (f.mime === `${GAPPS}spreadsheet`) return { filename: `${f.name}.xlsx`, bytes: await bytes(`${base}/drive/v3/files/${id}/export?mimeType=${enc(XLSX)}`, token, o) };
      if (f.mime === `${GAPPS}presentation`) return { filename: `${f.name}.pdf`, bytes: await bytes(`${base}/drive/v3/files/${id}/export?mimeType=application/pdf`, token, o) };
      if (f.mime.startsWith(GAPPS)) return fail(SKIP);
      return { filename: f.name, bytes: await bytes(`${base}/drive/v3/files/${id}?alt=media`, token, o) };
    },
    async calendars() {
      const j = await json<{ items?: { id: string; summary?: string }[] }>(`${base}/calendar/v3/users/me/calendarList?fields=items(id,summary)`, token, o);
      return (j.items ?? []).map((c) => ({ id: c.id, name: c.summary ?? c.id }));
    },
    async events(cal, from, to) {
      const q = new URLSearchParams({ singleEvents: 'true', orderBy: 'startTime', timeMin: from.toISOString(), timeMax: to.toISOString(), maxResults: '100', fields: 'items(id,updated,summary,location,start,end,status)' });
      type GE = { id: string; updated?: string; summary?: string; location?: string; status?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string } };
      const j = await json<{ items?: GE[] }>(`${base}/calendar/v3/calendars/${enc(safe(cal, GCAL))}/events?${q}`, token, o);
      return (j.items ?? []).filter((e) => e.status !== 'cancelled').map((e) => ({ id: e.id, calendarId: cal, version: String(e.updated ?? ''), title: e.summary ?? '', start: e.start?.dateTime ?? e.start?.date ?? '', end: e.end?.dateTime ?? e.end?.date ?? '', location: e.location }));
    },
    prepare(w) {
      if (w.kind === 'create_event') return { scope: 'calendar.events', op: 'create_event', url: `${base}/calendar/v3/calendars/${enc(safe(w.calendarId, GCAL))}/events`, init: { method: 'POST', headers: auth(token, { 'content-type': 'application/json' }), body: JSON.stringify({ summary: w.title, location: w.location, start: { dateTime: w.start }, end: { dateTime: w.end } }) } };
      if (w.kind === 'update_file') return { scope: 'drive.file', op: 'update_file', url: `${base}/upload/drive/v3/files/${enc(safe(w.fileId, GID))}?uploadType=media`, init: { method: 'PATCH', headers: auth(token, { 'content-type': 'text/plain' }), body: w.content } };
      const native = w.as === 'doc' ? `${GAPPS}document` : w.as === 'sheet' ? `${GAPPS}spreadsheet` : undefined, kind = w.as === 'sheet' ? 'text/csv' : mimeOf(w.filename);
      const body = `--B\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: w.filename, ...(native ? { mimeType: native } : {}) })}\r\n--B\r\nContent-Type: ${kind}\r\n\r\n${w.content}\r\n--B--`;
      return { scope: 'drive.file', op: 'save_file', url: `${base}/upload/drive/v3/files?uploadType=multipart`, init: { method: 'POST', headers: auth(token, { 'content-type': 'multipart/related; boundary=B' }), body } };
    },
  };
};

// An item is "id" in the signed-in user's drive, or "driveId|id" in another (a SharePoint library).
const MID = /^[A-Za-z0-9!_.=-]{1,300}(\|[A-Za-z0-9!_.=-]{1,300})?$/;
const at = (id: string) => { const [d, i] = safe(id, MID).includes('|') ? id.split('|') : [null, id]; return d ? `/drives/${enc(d)}/items/${enc(i)}` : `/me/drive/items/${enc(i)}`; };

export const microsoftSource: Adapter = (token, o) => {
  const base = baseUrl('GRAPH_API_BASE', 'https://graph.microsoft.com/v1.0', o.env);
  const sel = '$select=id,name,eTag,lastModifiedDateTime,size,file,folder';
  type MF = { id: string; name: string; eTag?: string; lastModifiedDateTime: string; size?: number; file?: { mimeType?: string }; folder?: object };
  const map = (f: MF, drive: string | null): RemoteFile => ({ id: drive ? `${drive}|${f.id}` : f.id, name: f.name, revision: String(f.eTag ?? f.lastModifiedDateTime), modified: f.lastModifiedDateTime, mime: f.file?.mimeType ?? '', size: f.size, folder: !!f.folder });
  return {
    async list(folder) {
      const drive = folder?.includes('|') ? folder.split('|')[0] : null;
      const j = await json<{ value?: MF[] }>(`${base}${folder ? at(folder) : '/me/drive/root'}/children?${sel}&$top=${MAX_PER_FOLDER}`, token, o);
      return (j.value ?? []).map((f) => map(f, drive));
    },
    async stat(id) { return map(await json(`${base}${at(id)}?${sel}`, token, o), id.includes('|') ? id.split('|')[0] : null); },
    async fetch(f) { return { filename: f.name, bytes: await bytes(`${base}${at(f.id)}/content`, token, o) }; }, // Word and Excel files are plain files here
    async calendars() {
      const j = await json<{ value?: { id: string; name?: string }[] }>(`${base}/me/calendars?$select=id,name`, token, o);
      return (j.value ?? []).map((c) => ({ id: c.id, name: c.name ?? c.id }));
    },
    async events(cal, from, to) {
      const q = new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $select: 'id,subject,start,end,location,lastModifiedDateTime,isCancelled', $top: '100' });
      type ME = { id: string; subject?: string; lastModifiedDateTime?: string; isCancelled?: boolean; start?: { dateTime?: string }; end?: { dateTime?: string }; location?: { displayName?: string } };
      const j = await json<{ value?: ME[] }>(`${base}/me/calendars/${enc(safe(cal, MID))}/calendarView?${q}`, token, o, { prefer: 'outlook.timezone="UTC"' });
      const z = (d?: string) => (d ? (/[zZ]|[+-]\d\d:\d\d$/.test(d) ? d : `${d}Z`) : '');
      return (j.value ?? []).filter((e) => !e.isCancelled).map((e) => ({ id: e.id, calendarId: cal, version: String(e.lastModifiedDateTime ?? ''), title: e.subject ?? '', start: z(e.start?.dateTime), end: z(e.end?.dateTime), location: e.location?.displayName || undefined }));
    },
    prepare(w) {
      if (w.kind === 'create_event') return { scope: 'Calendars.ReadWrite', op: 'create_event', url: `${base}/me/calendars/${enc(safe(w.calendarId, MID))}/events`, init: { method: 'POST', headers: auth(token, { 'content-type': 'application/json' }), body: JSON.stringify({ subject: w.title, location: { displayName: w.location ?? '' }, start: { dateTime: w.start, timeZone: 'UTC' }, end: { dateTime: w.end, timeZone: 'UTC' } }) } };
      if (w.kind === 'update_file') return { scope: 'Files.ReadWrite', op: 'update_file', url: `${base}${at(w.fileId)}/content`, init: { method: 'PUT', headers: auth(token, { 'content-type': 'text/plain' }), body: w.content } };
      return { scope: 'Files.ReadWrite', op: 'save_file', url: `${base}/me/drive/root:/${enc(w.filename)}:/content`, init: { method: 'PUT', headers: auth(token, { 'content-type': mimeOf(w.filename) }), body: w.content } };
    },
  };
};

// One adapter per provider. Another provider is one more line here (or `registerAdapter` in a test); nothing below changes.
export const ADAPTERS: Record<string, Adapter> = { google: googleSource, microsoft: microsoftSource };
export const registerAdapter = (name: string, make: Adapter) => { ADAPTERS[name] = make; };
const PROVIDER_OF: Record<string, Provider> = { google: 'google_workspace', microsoft: 'microsoft_365' };

// --- Connecting ------------------------------------------------------------------------------------------------------------------------------

export interface FilesDeps {
  st: Storage; assist: Assist; router: Router; jev?: Jev; net?: FetchOpts;
  now?: () => Date;
}
export interface Account { connection_id: string; auth: string; username: string; files: Picked[]; calendars: { id: string; name: string }[]; cursors: Record<string, string>; last_sync_at: Date | null; last_error: string | null }
export type AccountView = Account & { status: string; scopes: string[]; canWrite: boolean };
type Env = Record<string, string | undefined>;
const system = (dal: TenantDal) => ({ dal, profileId: 'system:files', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;

// Reading is the default. Saving is asked for only if the admin ticks it, and each save still needs an approval (see below).
export const startConnectOAuth = (a: Actor, p: OAuthProvider, username: string, env?: Env) => startOAuth(a, p, username, env, 'all');
export const startWorkplaceOAuth = (a: Actor, p: OAuthProvider, username: string, write = false, env?: Env) =>
  startOAuth(a, p, username, env, write ? 'workplace_write' : 'workplace');

export async function finishWorkplaceOAuth(a: Actor, code: string, state: string, o: FetchOpts = {}): Promise<string> {
  seal('', a.dal.tenantId, o.env); // fails now, before anything is stored, if the key is missing
  const { provider, username, purpose, creds } = await redeem(a, code, state, o, 'workplace');
  return createAccount(a, provider, username, creds, [...WORKPLACE[provider].names.read, ...(purpose === 'workplace_write' ? WORKPLACE[provider].names.write : [])], o.env);
}

async function createAccount(a: Actor, provider: OAuthProvider, username: string, creds: Extract<Credentials, { kind: 'oauth' }>, names: string[], env?: Env): Promise<string> {
  const id = await open(a.dal, a.profileId, PROVIDER_OF[provider], names);
  await putCredentials(a.dal, id, creds, env);
  await a.dal.insert('workplace_accounts', { connection_id: id, auth: provider, username });
  await appendAudit(a.dal, { actor: a.profileId, action: 'workplace.connected', entity: `connection:${id}`, after: { provider, username, scopes: names } });
  return id;
}

// One sign-in for mail, files and calendar (founder, 10 Nov 2026). It makes the same two connections as signing in twice would, each with its own
// copy of the credentials, so each can be revoked on its own and each is checked on every call. Read-only: saving back still asks separately.
// Microsoft gives a token for one service at a time, so both start with an expired token and ask for the one they need on first use.
export async function finishConnectOAuth(a: Actor, code: string, state: string, o: FetchOpts = {}): Promise<{ mailbox: string; files: string }> {
  seal('', a.dal.tenantId, o.env);
  const { provider, username, creds } = await redeem(a, code, state, o, 'all');
  const start = provider === 'microsoft' ? { ...creds, expires_at: 0 } : creds;
  const mailbox = await createMailbox(a, provider, OAUTH[provider].host, 993, username, start, o.env);
  const files = await createAccount(a, provider, username, start, [...WORKPLACE[provider].names.read], o.env);
  await appendAudit(a.dal, { actor: a.profileId, action: 'connect.completed', entity: `oauth:${provider}`, after: { provider, username, mailbox, files } });
  return { mailbox, files };
}

export async function listWorkplace(dal: TenantDal): Promise<AccountView[]> {
  const conns = new Map((await dal.find<{ id: string; provider: string; status: string; scopes: string[] }>('integration_connections')).filter((c) => c.provider === 'google_workspace' || c.provider === 'microsoft_365').map((c) => [c.id, c]));
  return (await dal.find<Account>('workplace_accounts')).filter((w) => conns.has(w.connection_id)).map((w) => {
    const c = conns.get(w.connection_id)!;
    return { ...w, status: c.status, scopes: c.scopes, canWrite: c.scopes.some((s) => /ReadWrite$|^drive\.file$|^calendar\.events$/.test(s)) };
  });
}

// The account and its connection, without touching any credential. A revoked or unknown one is refused.
async function accountOf(dal: TenantDal, id: string): Promise<{ acct: Account; provider: Provider; scopes: string[] }> {
  const [c] = await dal.find<{ provider: Provider; status: string; scopes: string[] }>('integration_connections', { id });
  const [acct] = await dal.find<Account>('workplace_accounts', { connection_id: id });
  if (!c || c.status !== 'connected' || !acct) return fail('This account is not connected.');
  return { acct, provider: c.provider, scopes: c.scopes };
}

// A signed-in session with the provider. Checked on every call, so revoking stops the next read or write.
async function connected(dal: TenantDal, id: string, d: Pick<FilesDeps, 'net'>): Promise<{ src: FileSource; acct: Account; provider: Provider; scopes: string[] }> {
  const { acct, provider, scopes } = await accountOf(dal, id);
  let creds = await getCredentials(dal, id, d.net?.env);
  if (!creds || creds.kind !== 'oauth') return fail('This account is not connected.');
  const make = ADAPTERS[acct.auth] ?? fail('This account is not connected.');
  if (creds.expires_at < Date.now() + 60_000) { creds = await refresh(acct.auth as OAuthProvider, creds, d.net, scopeOf(acct.auth as OAuthProvider, scopes.some((s) => /ReadWrite$|^drive\.file$|^calendar\.events$/.test(s)) ? 'workplace_write' : 'workplace')); await putCredentials(dal, id, creds, d.net?.env); }
  return { src: make(creds.access_token, d.net ?? {}), acct, provider, scopes };
}

// Folders and files that look like the business's own work, from their names and how recently they changed. Only a suggestion: the admin sees them
// ticked, changes the ticks and saves, and only what is saved is ever read. ponytail: English words; add the business's own terms from its glossary
// when a customer needs it.
const BUSINESS_WORDS = /\b(price|prices|pricing|quote|quotes|quotation|order|orders|invoice|invoices|client|clients|customer|customers|supplier|suppliers|vendor|delivery|deliveries|shipping|shipment|contract|contracts|catalog|catalogue|stock|inventory|purchase|po|rate|rates|tariff|terms|proposal)\b/i;
const RECENT_DAYS = 120;
export function suggestPicks(files: RemoteFile[], now = new Date()): Set<string> {
  const recent = (f: RemoteFile) => now.getTime() - new Date(f.modified).getTime() < RECENT_DAYS * 86_400_000;
  return new Set(files.filter((f) => BUSINESS_WORDS.test(f.name.replace(/[_.-]+/g, ' ')) && (f.folder || recent(f))).map((f) => f.id));
}

// What the admin can pick from: the top of the drive (or a folder), and the calendars. Nothing is read from any of it. `suggested` are the ids
// that look like business work.
export async function browse(a: Actor, id: string, d: Pick<FilesDeps, 'net'>, folder: string | null = null): Promise<{ files: RemoteFile[]; calendars: RemoteCalendar[]; suggested: string[] }> {
  await requireAdmin(a);
  const { src } = await connected(a.dal, id, d);
  const files = await src.list(folder);
  return { files, calendars: await src.calendars(), suggested: [...suggestPicks(files)] };
}

// A big picked folder holds things that are not business documents. Video, sound, archives and programs are never read. For the rest inside a
// picked folder, Jev decides whether it is a business document; unsure or down, it is read, because a person picked the folder. A file picked
// by itself is always read.
export const FILE_RELEVANCE: JevQuestion = {
  type: 'choice',
  instructions: 'Is this file a business document: prices, quotes, orders, invoices, contracts, delivery notes, client or supplier information?',
  criteria: {
    business: 'It looks like a document the business works with',
    other: 'It looks personal or unrelated: holiday photos, entertainment, a screenshot of nothing, a template for something else',
  },
};
const NEVER_READ = /(^(video|audio)\/)|zip|compressed|x-tar|rar|7z|executable|msdownload|x-msi|octet-stream-exe|font/i;
const NEVER_NAME = /\.(mp4|mov|avi|mkv|mp3|wav|m4a|zip|rar|7z|tar|gz|exe|msi|dmg|iso|ttf|otf|woff2?)$/i;
async function businessLike(a: Actor, jev: Jev | undefined, file: RemoteFile): Promise<'business' | 'skip' | 'unknown'> {
  if (NEVER_READ.test(file.mime) || NEVER_NAME.test(file.name)) return 'skip';
  if (!jev) return 'unknown';
  const d = await decide(a, jev, 'routing', FILE_RELEVANCE, { name: file.name, type: file.mime }).catch(() => undefined);
  return d?.ok ? (d.label === 'other' ? 'skip' : 'business') : 'unknown';
}

// Replaces the picked files, folders and calendars. Only picked ones are ever read.
export async function setPicks(a: Actor, id: string, p: { files: Picked[]; calendars: { id: string; name: string }[] }): Promise<void> {
  await requireAdmin(a);
  const [acct] = await a.dal.find<Account>('workplace_accounts', { connection_id: id });
  if (!acct) fail('No such account.');
  const clean = <T extends { id: string }>(xs: T[]) => [...new Map(xs.filter((x) => x.id).map((x) => [x.id, x])).values()];
  const files = clean(p.files).map((f) => ({ id: f.id, name: f.name, kind: f.kind === 'folder' ? 'folder' as const : 'file' as const })), calendars = clean(p.calendars);
  await a.dal.update('workplace_accounts', { files, calendars }, { connection_id: id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'workplace.picks_set', entity: `connection:${id}`, before: { files: acct.files.length, calendars: acct.calendars.length }, after: { files: files.map((f) => f.id), calendars: calendars.map((c) => c.id) } });
}

// Pick one file or folder by pasting its address or id (for anything below the top of the drive).
export async function pickById(a: Actor, id: string, d: Pick<FilesDeps, 'net'>, text: string): Promise<void> {
  await requireAdmin(a);
  const raw = text.trim(), fid = raw.match(/\/(?:d|folders)\/([A-Za-z0-9_-]+)/)?.[1] ?? raw;
  const [acct] = await a.dal.find<Account>('workplace_accounts', { connection_id: id });
  if (!acct) fail('No such account.');
  const f = await (await connected(a.dal, id, d)).src.stat(fid);
  await setPicks(a, id, { files: [...acct.files, { id: f.id, name: f.name, kind: f.folder ? 'folder' : 'file' }], calendars: acct.calendars });
}

// --- Reading ---------------------------------------------------------------------------------------------------------------------------------

// The provider-neutral "what changed since a cursor": for each picked file, its newest revision; for each picked folder, the files directly
// inside it changed after that folder's cursor. Whether a revision was already read is decided by the caller (the stored versions).
export async function changes(src: FileSource, picks: Picked[], cursors: Record<string, string>, keepDays = WORKPLACE_CURSOR_KEEP_DAYS, now = new Date()): Promise<{ file: RemoteFile; root: string }[]> {
  const out: { file: RemoteFile; root: string }[] = [];
  for (const p of picks) {
    if (p.kind === 'file') { out.push({ file: await src.stat(p.id), root: p.id }); continue; }
    const since = cursors[p.id] && now.getTime() - new Date(cursors[p.id]).getTime() < keepDays * 86_400_000 ? cursors[p.id] : null;
    const seen = new Set([p.id]), queue: { id: string; depth: number }[] = [{ id: p.id, depth: 0 }];
    let found = 0;
    for (let i = 0; i < queue.length && found < MAX_PER_FOLDER; i++) {
      for (const f of await src.list(queue[i].id)) {
        if (f.folder) { if (!seen.has(f.id) && queue[i].depth < MAX_DEPTH && seen.size < MAX_FOLDERS) { seen.add(f.id); queue.push({ id: f.id, depth: queue[i].depth + 1 }); } continue; }
        if (found < MAX_PER_FOLDER && (!since || f.modified > since)) { out.push({ file: f, root: p.id }); found++; }
      }
    }
  }
  return out;
}

const plain = (e: unknown) => (e instanceof AccountError ? e.message : 'Something went wrong while reading this account.');

export interface SyncResult { files: number; unchanged: number; events: number; filtered: number; skipped: string[]; error?: string }

// Reads what changed in the picked files, folders and calendars. Never throws for a provider problem: it records it on the account.
// A changed file adds a version and keeps the old one. An unchanged file adds nothing.
export async function syncAccount(dal: TenantDal, id: string, d: FilesDeps): Promise<SyncResult> {
  const r: SyncResult = { files: 0, unchanged: 0, events: 0, filtered: 0, skipped: [] };
  const started = (d.now?.() ?? new Date());
  const cursors: Record<string, string> = {};
  let acct: Account | undefined;
  try {
    const s = await connected(dal, id, d);
    acct = s.acct;
    Object.assign(cursors, acct.cursors);
    const failed = new Set<string>();
    for (const { file, root } of await changes(s.src, acct.files, acct.cursors, undefined, started)) {
      try {
        if (file.folder) continue;
        if ((await dal.find('workplace_files', { connection_id: id, file_id: file.id, revision: file.revision })).length) { r.unchanged++; continue; }
        if (root !== file.id && (await businessLike(system(dal), d.jev, file)) === 'skip') { r.filtered++; r.skipped.push(`${file.name}: not a business document`); continue; }
        if ((file.size ?? 0) > WORKPLACE_MAX_FILE_BYTES) { r.skipped.push(`${file.name}: too large`); continue; }
        const got = await s.src.fetch(file);
        if (got.bytes.length > WORKPLACE_MAX_FILE_BYTES) { r.skipped.push(`${file.name}: too large`); continue; }
        const rec = await receive(system(dal), d.st, d.assist, d.router, { filename: got.filename, bytes: got.bytes });
        await dal.insert('workplace_files', { id: randomUUID(), connection_id: id, provider: acct.auth, file_id: file.id, revision: file.revision, name: file.name, document_id: rec.ingested.id });
        await appendAudit(dal, { actor: 'system:files', action: 'workplace.file_read', entity: `connection:${id}`, source: `source_document:${rec.ingested.id}`, after: { provider: acct.auth, file_id: file.id, revision: file.revision, name: file.name } });
        r.files++;
      } catch (e) { failed.add(root); r.skipped.push(`${file.name}: ${e instanceof AccountError && e.message === SKIP ? 'this kind of file cannot be read' : plain(e)}`); if (!(e instanceof AccountError)) r.error = plain(e); }
    }
    for (const p of acct.files) if (!failed.has(p.id)) cursors[p.id] = started.toISOString();
    if (acct.calendars.length) {
      if (!d.jev) r.skipped.push('calendars: Jev is needed to read events into memory');
      else {
        const from = new Date(started.getTime() - WORKPLACE_LOOKBACK_DAYS * 86_400_000), to = new Date(started.getTime() + CALENDAR_WINDOW_DAYS * 86_400_000);
        for (const cal of acct.calendars) r.events += await syncCalendar(dal, id, acct.auth, s.src, cal.id, from, to, d.jev);
      }
    }
  } catch (e) { r.error = plain(e); }
  if (r.files) { try { await proposePricesAll(dal); } catch { /* the next sync tries again */ } }
  if ((await dal.find<{ status: string }>('integration_connections', { id }))[0]?.status === 'connected') {
    await dal.update('workplace_accounts', { cursors, last_sync_at: started.toISOString(), last_error: r.error ?? null }, { connection_id: id });
  }
  return r;
}

// Each event becomes an agent-observed fact whose source is the event itself. A changed event is a proposal to replace the old one; like
// every agent-observed item it waits for a person (memory rules). A calendar is only ever read.
async function syncCalendar(dal: TenantDal, id: string, provider: string, src: FileSource, calendarId: string, from: Date, to: Date, jev: Jev): Promise<number> {
  let n = 0;
  for (const e of await src.events(calendarId, from, to)) {
    const [seen] = await dal.find<{ version: string }>('workplace_events', { connection_id: id, event_id: `${calendarId}/${e.id}` });
    if (seen?.version === e.version) continue;
    const day = (x: string) => (/^\d{4}-\d\d-\d\d/.test(x) ? x.slice(0, 10) : undefined), start = day(e.start), end = day(e.end);
    const item = await addItem(system(dal), jev, {
      type: 'fact', entityKey: `event:${provider}:${calendarId}/${e.id}`, field: 'event', value: { title: e.title, start: e.start, end: e.end, ...(e.location ? { location: e.location } : {}) },
      ...(start ? { validFrom: start, validTo: end && end >= start ? end : start } : {}),
      sourceReference: `calendar_event:${provider}:${calendarId}/${e.id}`, author: 'agent:calendar',
    });
    const row = { version: e.version, memory_item_id: item.id || null };
    if (seen) await dal.update('workplace_events', row, { connection_id: id, event_id: `${calendarId}/${e.id}` });
    else await dal.insert('workplace_events', { connection_id: id, event_id: `${calendarId}/${e.id}`, ...row });
    n++;
  }
  return n;
}

export const versionsOf = (dal: TenantDal, id: string, fileId: string) =>
  dal.find<{ revision: string; name: string; document_id: string; read_at: Date }>('workplace_files', { connection_id: id, file_id: fileId });

// --- Polling (off until WORKPLACE_SYNC_SECONDS or the environment sets an interval; the interval is an open decision) ------------------------

export async function syncAll(db: Queryable, d: FilesDeps, tenants?: string[]): Promise<number> {
  let n = 0;
  for (const t of tenants ?? await listTenantIds(db)) {
    const dal = new TenantDal(db, t);
    if (await allPaused(dal)) continue; // the big red button
    for (const c of await dal.find<{ id: string; provider: string; status: string }>('integration_connections', { status: 'connected' })) {
      if (c.provider === 'google_workspace' || c.provider === 'microsoft_365') n += (await syncAccount(dal, c.id, d)).files;
    }
  }
  return n;
}
export function startFileSync(db: Queryable, d: FilesDeps, seconds: number): () => void {
  let busy = false;
  const timer = setInterval(() => { if (!busy) { busy = true; syncAll(db, d).catch(() => {}).finally(() => { busy = false; }); } }, seconds * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

// --- Writes (approval first, then sent once, and only while third_party_send is ON) ---------------------------------------------------------
// This is the existing export pattern (integrations.ts: requestWrite / sendApproved), not a second one.

const TEXT_LIMIT = WORKPLACE_MAX_FILE_BYTES;
function checkWrite(w: WorkplaceWrite): void {
  if (w.kind === 'save_file') { if (!w.filename.trim() || w.filename.length > 200 || /[\\/\0]/.test(w.filename)) fail('Give the file a name without slashes.'); }
  if ((w.kind === 'save_file' || w.kind === 'update_file') && Buffer.byteLength(w.content) > TEXT_LIMIT) fail('That file is too large to save.');
  if (w.kind === 'create_event') {
    if (!w.title.trim() || Number.isNaN(Date.parse(w.start)) || Number.isNaN(Date.parse(w.end)) || Date.parse(w.end) < Date.parse(w.start)) fail('An event needs a title and a start time before its end time.');
  }
  if (!['save_file', 'update_file', 'create_event'].includes(w.kind)) fail('That kind of change is not supported.');
}
const describe = (w: WorkplaceWrite) =>
  w.kind === 'save_file' ? `Save "${w.filename}" to your files` : w.kind === 'update_file' ? 'Replace the content of a file you picked' : `Add "${w.title}" to your calendar`;

export async function requestWorkplaceWrite(a: Actor, id: string, w: WorkplaceWrite, sourceRef: string): Promise<string> {
  await requireAdmin(a);
  return proposeWorkplaceWrite(a, id, w, sourceRef);
}
// What a helper may do by itself: put the card in front of a person. Nothing is sent until someone decides it.
async function proposeWorkplaceWrite(a: Actor, id: string, w: WorkplaceWrite, sourceRef: string): Promise<string> {
  checkWrite(w);
  const { acct, scopes } = await accountOf(a.dal, id);
  if (!scopes.includes(writeScopeOf(acct.auth, w))) fail('Saving to this account was not allowed when it was connected.');
  // Only a file the platform has read can be replaced: nothing is overwritten that nobody picked.
  if (w.kind === 'update_file' && !(await a.dal.find('workplace_files', { connection_id: id, file_id: w.fileId })).length && !acct.files.some((f) => f.id === w.fileId)) fail('Only a file that was picked can be replaced.');
  return requestWrite(a, describe(w), { connectionId: id, write: w }, sourceRef);
}
const writeScopeOf = (auth: string, w: WorkplaceWrite) => auth === 'microsoft' ? (w.kind === 'create_event' ? 'Calendars.ReadWrite' : 'Files.ReadWrite') : (w.kind === 'create_event' ? 'calendar.events' : 'drive.file');

// Sends what the approver approved (their edit if they made one), once, only if saving is switched on, and only while the account is connected.
export function applyWorkplaceWrite(a: Actor, net: Net, approvalId: string, d: Pick<FilesDeps, 'net'> = {}): Promise<unknown> {
  return sendApproved(a, approvalId, async (after: { connectionId?: string; write?: WorkplaceWrite }) => {
    if (!after?.connectionId || !after.write) fail('No such export.');
    const w = after.write!;
    checkWrite(w); // the approver may have edited it
    const { src, provider, acct } = await connected(a.dal, after.connectionId!, d);
    const req = src.prepare(w);
    const out = await callOut(a, net, provider, req.scope, req.op, { url: req.url, init: req.init });
    await appendAudit(a.dal, { actor: a.profileId, action: 'workplace.write_sent', entity: `approval:${approvalId}`, after: { provider: acct.auth, kind: w.kind } });
    return out;
  });
}

// A helper adds an event to the business's connected, write-allowed Google calendar: only the card. "Do it" (approved by a person) is what puts it in the calendar.
export async function proposeCalendarEvent(a: Actor, e: { title: string; start: string; end: string; location?: string }, sourceRef: string): Promise<string> {
  const acct = (await listWorkplace(a.dal)).find((w) => w.auth === 'google' && w.status === 'connected' && w.canWrite && w.calendars.length);
  if (!acct) return fail('No Google calendar is connected with permission to add events, so I cannot add this. An admin can allow it in Settings.');
  return proposeWorkplaceWrite(a, acct.connection_id, { kind: 'create_event', calendarId: acct.calendars[0].id, ...e }, sourceRef);
}

// After "Do it" on an event card the platform puts it in the calendar itself, once, only with sending on. The server gives it a real network; tests do not, so they send nothing.
let workplaceNet: Net | null = null, workplaceDeps: Pick<FilesDeps, 'net'> = {};
export const setWorkplaceNet = (n: Net | null, d: Pick<FilesDeps, 'net'> = {}) => { workplaceNet = n; workplaceDeps = d; };
onApproved('export', async (a, ap) => {
  const w = (ap.proposal.after as { write?: WorkplaceWrite } | null)?.write;
  if (!workplaceNet || w?.kind !== 'create_event') return;
  const done = await applyWorkplaceWrite(a, workplaceNet, ap.id, workplaceDeps).then(() => true, async (e) => { await appendAudit(a.dal, { actor: a.profileId, action: 'workplace.write_failed', entity: `approval:${ap.id}`, after: { error: String(e instanceof Error ? e.message : e).slice(0, 200) } }); return false; });
  void done;
});
