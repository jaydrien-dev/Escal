import { proposePricesAll } from '../extraction/priceproposal.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { Assist, Storage } from '../extraction/extract.ts';
import { receive, type Router } from '../ingestion/pipeline.ts';
import type { Jev } from '../decisions/jev.ts';
import type { Drafter } from '../workflows/builder.ts';
import { autoDraft } from '../workflows/design.ts';
import type { Executors } from '../workflows/engine.ts';
import { FIRST_PULL_MESSAGES } from '../config/asks.ts';
import type { Writer } from '../agents/writer.ts';
import { dispatchRuns, productionExecutors } from '../workflows/dispatch.ts';
import { watchTasks } from '../workflows/tasks.ts';
import { scanShadow, triggerShadows } from '../workflows/shadow.ts';
import { listTenantIds, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { allPaused } from '../agents/core.ts';
import { fetchMessage, listFolders, login, openFolder, searchText, tlsTransport, uidsAfter, type Auth, type ImapTransport } from './imap.ts';
import { open } from './integrations.ts';
import type { FetchOpts } from './net.ts';
import { appendTestMessage, createTestFolder } from './imap.ts';
import { OAUTH, redeem, refresh, scopeOf, type OAuthProvider } from './oauth.ts';
import { intakeClientMail } from '../chat/intake.ts';
import { guardMail } from '../chat/fraudguard.ts';
import type { QuoteParser } from '../chat/session.ts';
import { parseEml } from '../ingestion/eml.ts';
import { getCredentials, putCredentials, seal, type Credentials } from './secrets.ts';

// Reading a customer's mailbox over IMAP (Session 13A). Read-only: see imap.ts. Each message becomes a message file for the
// Session 3 pipeline, so attachments and extraction follow the normal path. Sending mail stays behind `third_party_send` (OFF).
export interface MailDeps {
  st: Storage; assist: Assist; router: Router;
  connect?: (host: string, port: number) => Promise<ImapTransport>; // tests pass a fake mail server
  net?: FetchOpts;
  // How far back the first pull goes, per folder. Default: FIRST_PULL_MESSAGES (founder, 6 Nov 2026).
  firstPull?: number;
  maxPerPull?: number;
  drafter?: Drafter; // drafts a workflow from the evidence once enough mail has been read
  writer?: Writer; // writes the drafts and working-out of the steps that run by themselves (with jev, it starts live workflows from new mail)
  jev?: Jev; // compares what people did with what the workflow would have done (shadow mode); without it that step is skipped
  quoter?: QuoteParser; // reads an enquiry into quote lines so a quote preview is waiting (chat/intake.ts); without it no quote is read from mail
  executors?: Executors; // how a step does its work when a version runs beside the people (shadow mode, Session 13C)
}
type Env = Record<string, string | undefined>;
interface Mailbox { connection_id: string; auth: 'password' | OAuthProvider; host: string; port: number; username: string; folders: string[]; sent_folders: string[]; cursors: Record<string, { uidValidity: number; lastUid: number }>; last_pull_at: Date | null; last_error: string | null }
export type MailboxView = Mailbox & { status: string };

const system = (dal: TenantDal) => ({ dal, profileId: 'system:mailbox', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;

export async function create(a: Actor, auth: Mailbox['auth'], host: string, port: number, username: string, creds: Credentials, env?: Env): Promise<string> {
  seal('', a.dal.tenantId, env); // fails now, before anything is stored, if the key is missing
  const id = await open(a.dal, a.profileId, 'mailbox', ['imap.read']);
  await putCredentials(a.dal, id, creds, env);
  await a.dal.insert('mailboxes', { connection_id: id, auth, host, port, username });
  await appendAudit(a.dal, { actor: a.profileId, action: 'mailbox.added', entity: `connection:${id}`, after: { auth, host, port, username } });
  return id;
}

// Any provider, with an app password.
// The mail server is worked out from the address, so the person types an email address and a password, nothing else.
const KNOWN_HOSTS: Record<string, string> = {
  'gmail.com': 'imap.gmail.com', 'googlemail.com': 'imap.gmail.com',
  'outlook.com': 'outlook.office365.com', 'hotmail.com': 'outlook.office365.com', 'live.com': 'outlook.office365.com', 'msn.com': 'outlook.office365.com',
  'yahoo.com': 'imap.mail.yahoo.com', 'ymail.com': 'imap.mail.yahoo.com', 'zoho.com': 'imap.zoho.com', 'icloud.com': 'imap.mail.me.com', 'me.com': 'imap.mail.me.com',
};
export function guessImapHost(email: string): string {
  const domain = email.split('@')[1]?.trim().toLowerCase() ?? '';
  return KNOWN_HOSTS[domain] ?? (domain ? `imap.${domain}` : '');
}

export async function connectMailbox(a: Actor, f: { host?: string; port?: number; username: string; password: string }, env?: Env): Promise<string> {
  await requireAdmin(a);
  const host = (f.host?.trim() || guessImapHost(f.username)).toLowerCase(), port = f.port ?? 993;
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) throw new AccountError('Enter the mail server name and port.');
  if (!/^[^\s@]+@[^\s@]+$/.test(f.username) || !f.password) throw new AccountError('Enter the mailbox address and its app password.');
  return create(a, 'password', host, port, f.username, { kind: 'password', password: f.password }, env);
}

// The provider sent the admin back (see oauth.ts). Creates the connection from the tokens.
export async function finishMailboxOAuth(a: Actor, code: string, state: string, o: FetchOpts = {}): Promise<string> {
  const { provider, username, creds } = await redeem(a, code, state, o);
  return create(a, provider, OAUTH[provider].host, 993, username, creds, o.env);
}

export async function listMailboxes(dal: TenantDal): Promise<MailboxView[]> {
  const conns = new Map((await dal.find<{ id: string; status: string }>('integration_connections', { provider: 'mailbox' })).map((c) => [c.id, c.status]));
  return (await dal.find<Mailbox>('mailboxes')).filter((m) => conns.has(m.connection_id)).map((m) => ({ ...m, status: conns.get(m.connection_id)! }));
}

// Nobody has chosen folders: read the inbox and the sent folder, and treat the sent folder as what people sent. "Choose folders" stays for
// anyone who wants different ones. ponytail: matched by name; read the server's special-use flags if a provider names Sent oddly.
async function pickFolders(dal: TenantDal, id: string, t: ImapTransport, m: Mailbox): Promise<Mailbox> {
  if (m.folders.length) return m;
  const all = await listFolders(t);
  const inbox = all.find((f) => f.toUpperCase() === 'INBOX');
  const sent = all.filter((f) => /\bsent\b/i.test(f)).slice(0, 1);
  const folders = [...(inbox ? [inbox] : []), ...sent];
  if (!folders.length) return m;
  await dal.update('mailboxes', { folders, sent_folders: sent }, { connection_id: id });
  await appendAudit(dal, { actor: 'system:mailbox', action: 'mailbox.folders_set', entity: `connection:${id}`, before: { folders: [] }, after: { folders, sent_folders: sent, automatic: true } });
  return { ...m, folders, sent_folders: sent };
}

// One signed-in session. A revoked or unknown connection is refused here, on every call, so a revoke stops the next pull.
export async function session<T>(dal: TenantDal, id: string, d: MailDeps, fn: (t: ImapTransport, m: Mailbox) => Promise<T>): Promise<T> {
  const [c] = await dal.find<{ status: string }>('integration_connections', { id, provider: 'mailbox' });
  if (!c || c.status !== 'connected') throw new AccountError('This mailbox is not connected.');
  const [m] = await dal.find<Mailbox>('mailboxes', { connection_id: id });
  let creds = await getCredentials(dal, id, d.net?.env);
  if (!m || !creds) throw new AccountError('This mailbox is not connected.');
  let auth: Auth;
  if (creds.kind === 'password') auth = { kind: 'password', user: m.username, password: creds.password };
  else {
    if (creds.expires_at < Date.now() + 60_000) { creds = await refresh(m.auth as OAuthProvider, creds, d.net, scopeOf(m.auth as OAuthProvider, 'mail')); await putCredentials(dal, id, creds, d.net?.env); }
    auth = { kind: 'oauth', user: m.username, token: creds.access_token };
  }
  const t = await (d.connect ?? ((h, p) => tlsTransport(h, p, d.net?.env)))(m.host, m.port);
  try { await login(t, auth); return await fn(t, m); } finally { t.close(); }
}

export async function availableFolders(a: Actor, id: string, d: MailDeps): Promise<string[]> {
  await requireAdmin(a);
  return session(a.dal, id, d, (t) => listFolders(t));
}

export async function setFolders(a: Actor, id: string, folders: string[]): Promise<void> {
  await requireAdmin(a);
  const [m] = await a.dal.find<Mailbox>('mailboxes', { connection_id: id });
  if (!m) throw new AccountError('No such mailbox.');
  const next = [...new Set(folders.map((f) => f.trim()).filter(Boolean))];
  await a.dal.update('mailboxes', { folders: next }, { connection_id: id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'mailbox.folders_set', entity: `connection:${id}`, before: { folders: m.folders }, after: { folders: next } });
}

// Which of the folders being read hold what people sent. Shadow mode compares the workflow's proposal with what appears there.
export async function setSentFolders(a: Actor, id: string, rawFolders: string[]): Promise<void> {
  const folders = rawFolders.filter((f) => f !== TEST_FOLDER_NAME); // the test folder is never a sent folder
  await requireAdmin(a);
  const [m] = await a.dal.find<Mailbox>('mailboxes', { connection_id: id });
  if (!m) throw new AccountError('No such mailbox.');
  const next = [...new Set(folders.map((f) => f.trim()).filter(Boolean))];
  if (next.some((f) => !m.folders.includes(f))) throw new AccountError('Choose the sent folder from the folders being read.');
  await a.dal.update('mailboxes', { sent_folders: next }, { connection_id: id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'mailbox.sent_folders_set', entity: `connection:${id}`, before: { sent_folders: m.sent_folders }, after: { sent_folders: next } });
}

// What the headers say: the Message-ID (or a hash of the bytes when there is none), who it is from, the thread it belongs to
// (the first message of the thread, from References or In-Reply-To, else itself) and the Date header.
// A header may carry non-ASCII text as =?utf-8?B?...?= or =?utf-8?Q?...?= words.
const decodeWords = (v: string) => v.replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_m, k: string, t: string) =>
  k.toLowerCase() === 'b' ? Buffer.from(t, 'base64').toString('utf8') : Buffer.from(t.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'));
export function mailMeta(raw: Buffer): { mid: string; sender: string | null; senderName: string | null; subject: string | null; threadKey: string; sentAt?: string } {
  const head = raw.toString('latin1', 0, Math.min(raw.length, 65536)).split(/\r?\n\r?\n/)[0].replace(/\r?\n[ \t]+/g, ' ');
  const h = (n: string) => head.match(new RegExp(`^${n}:[ \\t]*(.*)$`, 'im'))?.[1];
  const mid = h('message-id')?.trim().split(/\s+/)[0] || `nomid:${createHash('sha256').update(raw).digest('hex')}`;
  const from = h('from'), date = h('date') ? new Date(h('date')!) : null;
  const name = from?.match(/^\s*"?([^"<]+?)"?\s*</)?.[1];
  return {
    senderName: name ? decodeWords(name).trim() || null : null, subject: h('subject') ? decodeWords(h('subject')!).trim() : null,
    mid, sender: (from?.match(/<([^>]+)>/)?.[1] ?? from?.match(/[^\s<>,"]+@[^\s<>,"]+/)?.[0])?.toLowerCase() ?? null,
    threadKey: h('references')?.match(/<[^>]+>/)?.[0] ?? h('in-reply-to')?.match(/<[^>]+>/)?.[0] ?? mid,
    sentAt: date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined,
  };
}

// Only our own plain-English errors are kept; anything else could hold mail text or a secret.
const say = (e: unknown) => (e instanceof AccountError ? e.message : 'Something went wrong while reading this mailbox.');

// Reads one message and stores it unless its Message-ID is already stored. Returns true when it was new.
async function ingestOne(dal: TenantDal, id: string, m: Mailbox, folder: string, t: ImapTransport, uid: number, d: MailDeps, live = true): Promise<boolean> {
  const raw = await fetchMessage(t, uid), { mid, sender, senderName, subject, threadKey, sentAt } = mailMeta(raw);
  if ((await dal.find('mail_messages', { connection_id: id, message_id: mid })).length) return false;
  const r = await receive(system(dal), d.st, d.assist, d.router, { filename: `mail-${uid}.eml`, bytes: raw });
  await dal.insert('mail_messages', { id: randomUUID(), connection_id: id, provider: m.host, folder, uid, message_id: mid, document_id: r.ingested.id, sender, thread_key: threadKey, ...(sentAt ? { sent_at: sentAt } : {}) });
  await appendAudit(dal, { actor: 'system:mailbox', action: 'mailbox.message_ingested', entity: `connection:${id}`, source: `source_document:${r.ingested.id}`, after: { provider: m.host, folder, message_id: mid } });
  // A new message in a folder people receive in is a real trigger. Older mail brought in by a search is not.
  if (live && (!m.sent_folders.includes(folder) || folder === TEST_FOLDER_NAME)) { // the test folder holds inbound-style mail whatever the form says
    // Mail that asks to change where money is paid is flagged for a person before anything else (chat/fraudguard.ts). A problem here never stops mail from being read.
    try { const eml = parseEml(raw); await guardMail(dal, d.jev, { sender, senderName, replyTo: eml.replyTo, subject, text: eml.text, documentId: r.ingested.id }); }
    catch (e) { await appendAudit(dal, { actor: 'system:mailbox', action: 'mailbox.guard_failed', entity: `connection:${id}`, after: { reason: e instanceof Error ? e.message.slice(0, 160) : 'unknown' } }); }
    // Mail from a client opens or joins that client's chat (chat/intake.ts). Whether it is from a client is Jev's decision; a problem here never stops mail from being read.
    try { await intakeClientMail(dal, d.jev, { sender, senderName, subject, text: parseEml(raw).text, documentId: r.ingested.id, own: [m.username] }, d.writer ? { writer: d.writer, quoter: d.quoter } : undefined); }
    catch (e) { await appendAudit(dal, { actor: 'system:mailbox', action: 'mailbox.intake_failed', entity: `connection:${id}`, after: { reason: e instanceof AccountError ? e.message : 'could not open a client chat' } }); }
    const trigger = { type: 'new_email', thread_key: threadKey, document_id: r.ingested.id };
    const dd = d.jev && d.writer ? { jev: d.jev, writer: d.writer, st: d.st } : null;
    await triggerShadows(dal, trigger, d.executors ?? (dd ? productionExecutors(dal, dd) : undefined));
    // New work starts the live workflow (Session 13G). A problem here never stops mail from being read.
    if (dd) { try { await dispatchRuns(dal, trigger, dd); } catch (e) { await appendAudit(dal, { actor: 'system:dispatch', action: 'dispatch.failed', entity: `connection:${id}`, after: { reason: e instanceof AccountError ? e.message : 'could not start the workflow' } }); } }
  }
  return true;
}

// Old mail is not read by the scheduled pull. This brings up matching older messages when someone asks (admin, one search, newest
// first, at most `limit`). It does not touch the cursor, so scheduled pulls are unaffected. ponytail: text search by the mail server only.
export async function pullOlder(a: Actor, id: string, query: string, d: MailDeps, limit = 10): Promise<{ imported: number; found: number }> {
  await requireAdmin(a);
  const q = query.trim();
  if (!q || q.length > 200) throw new AccountError('Type what to look for.');
  let imported = 0, found = 0;
  await session(a.dal, id, d, async (t, m) => {
    for (const folder of m.folders) {
      await openFolder(t, folder);
      const hits = (await searchText(t, q)).slice(-limit);
      found += hits.length;
      for (const uid of hits) if (await ingestOne(a.dal, id, m, folder, t, uid, d, false)) imported++;
    }
  });
  await appendAudit(a.dal, { actor: a.profileId, action: 'mailbox.older_pulled', entity: `connection:${id}`, after: { found, imported } });
  return { imported, found };
}

// Reads new mail from the chosen folders. Never throws for a mail problem: it records it on the mailbox (last_error) and returns it.
// A message that cannot be stored stops that pull at that message, so nothing is skipped and nothing is lost.
export async function pullMailbox(dal: TenantDal, id: string, d: MailDeps): Promise<{ imported: number; error?: string }> {
  let imported = 0, error: string | undefined;
  try {
    await session(dal, id, d, async (t, box) => {
      const m = await pickFolders(dal, id, t, box);
      const cursors = { ...m.cursors };
      try {
        for (const folder of m.folders) {
          const { uidValidity } = await openFolder(t, folder);
          const cur = cursors[folder];
          let last: number;
          if (cur && cur.uidValidity === uidValidity) last = cur.lastUid;
          else if (cur) last = 0; // the server rebuilt the folder: read it again, Message-ID stops repeats
          else { const all = await uidsAfter(t, 0); const n = d.firstPull ?? FIRST_PULL_MESSAGES; last = n >= all.length ? 0 : all[all.length - n - 1]; }
          cursors[folder] = { uidValidity, lastUid: last };
          for (const uid of (await uidsAfter(t, last)).slice(0, d.maxPerPull ?? 50)) {
            if (await ingestOne(dal, id, m, folder, t, uid, d)) imported++;
            cursors[folder] = { uidValidity, lastUid: uid };
          }
        }
      } finally {
        await dal.update('mailboxes', { cursors }, { connection_id: id }); // progress is kept even when a later message fails
      }
    });
  } catch (e) { error = say(e); }
  if (imported) { try { await proposePricesAll(dal); } catch { /* the next pull tries again */ } } // prices read from the mail become cards to approve
  if ((await dal.find<{ status: string }>('integration_connections', { id }))[0]?.status === 'connected') {
    await dal.update('mailboxes', { last_pull_at: new Date().toISOString(), last_error: error ?? null }, { connection_id: id });
    // Then compare what people sent with what the workflow would have done. A problem there never makes the pull fail.
    if (d.jev && !error) { try { await scanShadow(dal, d.st, d.jev); } catch { /* the next pull tries again */ } try { await watchTasks(dal, d.st, d.jev, new Date(), d.executors); } catch { /* the next pull tries again */ } }
    if (d.drafter && !error) { try { await autoDraft(dal, d.drafter, new Date(), d.jev); } catch { /* the next pull tries again */ } }
  }
  return { imported, error };
}

// --- Polling ------------------------------------------------------------------------------------------------------------
// Every 60 seconds unless MAIL_POLL_SECONDS says otherwise (founder: "maybe like 1 minute", 5 Nov 2026; 0 turns it off).
// ponytail: one process, one timer, tenants in turn. Move to a job queue when there is more than one server.
export const pollSeconds = (env: Env = process.env) => { const n = env.MAIL_POLL_SECONDS === undefined || env.MAIL_POLL_SECONDS === '' ? 60 : Number(env.MAIL_POLL_SECONDS); return n > 0 ? n : null; };

export async function pollOnce(db: Queryable, d: MailDeps, tenants?: string[]): Promise<number> {
  const ids = tenants ?? await listTenantIds(db);
  let n = 0;
  for (const tenant of ids) {
    const dal = new TenantDal(db, tenant);
    if (await allPaused(dal)) continue; // the big red button
    for (const c of await dal.find<{ id: string }>('integration_connections', { provider: 'mailbox', status: 'connected' })) n += (await pullMailbox(dal, c.id, d)).imported;
  }
  return n;
}

export function startPolling(db: Queryable, d: MailDeps, seconds: number): () => void {
  let busy = false;
  const timer = setInterval(() => { if (!busy) { busy = true; pollOnce(db, d).catch(() => {}).finally(() => { busy = false; }); } }, seconds * 1000);
  timer.unref();
  return () => clearInterval(timer);
}


// Synthetic test mail (founder, 11 Nov 2026): puts the built-in synthetic emails into a folder called Escal-test of a connected mailbox, so the pull has
// safe messages to read while real mail is refused. The folder is the only place it ever writes (see integrations/imap.ts), admin only, audited.
const TEST_FOLDER_NAME = 'Escal-test';
const TEST_MAIL_DIR = join(import.meta.dirname, '..', 'fixtures', 'synthetic');
const TEST_MAIL = ['multi-supplier', 'amendment', 'mid-validity-change', 'mixed-language', 'order-confirmation', 'client-enquiry', 'client-question', 'client-thanks', 'payment-change'];
export async function addTestMail(a: Actor, id: string, d: MailDeps): Promise<number> {
  await requireAdmin(a);
  let n = 0;
  await session(a.dal, id, d, async (t) => {
    await createTestFolder(t, 'Escal-test');
    // Each run gives every message a new Message-ID, so a second run is read as new mail (an earlier run's copies stay in the folder).
    const run = randomUUID().slice(0, 8);
    for (const name of TEST_MAIL) {
      const body = readFileSync(join(TEST_MAIL_DIR, `${name}.eml`), 'utf8').replace(/^Message-ID:.*\r?\n/im, '');
      await appendTestMessage(t, 'Escal-test', Buffer.from(`Message-ID: <tm-${run}-${++n}@example.test>\n${body}`));
    }
  });
  await appendAudit(a.dal, { actor: a.profileId, action: 'mailbox.test_mail_added', entity: `connection:${id}`, after: { folder: 'Escal-test', messages: n } });
  return n;
}
