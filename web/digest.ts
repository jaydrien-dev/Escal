import { createHash, randomBytes, randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { DEADLINES_IN_EMAIL, DIGEST_HOUR_UTC, LINK_EXPIRY_HOURS } from '../config/asks.ts';
import { deadlinesFor } from '../agents/secretary.ts';
import { checkHost } from '../integrations/net.ts';
import { approve, canDecide, type ApprovalRow } from '../approvals/approvals.ts';
import { approveAllGeneral } from '../memory/memory.ts';
import { listTenantIds, TenantDal, type Queryable } from '../tenancy/dal.ts';
import { bulkSafe, handledSince } from './inbox.ts';
import { memoryInbox } from './tabs.ts';

// The daily digest and one-tap links (Session 13F, spec D32, founder 6 Nov 2026). Work comes to people: one short email a day to each
// person of the organisation, listing only their own items, so no one has to remember to open the app.
// - It goes only to active members of that organisation, by email, and says nothing a stranger could use: titles, no values.
// - A one-tap link covers ONE routine thing for ONE person. Opening it changes nothing (mail scanners open links); a button on the page
//   does, once. Money, commitments and identity never get one, and an admin's items open the app, where sign-in and two-step apply.
// - Nothing is compared between people: each digest holds its own person's items only.

export interface Mail { to: string; subject: string; text: string; replyTo?: string }
export interface Sender { send(m: Mail): Promise<void> }

// Plain SMTP, set by environment variables, off until they are. Which mail service sends it is the founder's open decision.
export function smtpSender(env: Record<string, string | undefined> = process.env): Sender | null {
  if (!env.SMTP_HOST || !env.SMTP_FROM) return null;
  const host = env.SMTP_HOST;
  const transport = nodemailer.createTransport({ host, port: Number(env.SMTP_PORT || 587), secure: env.SMTP_SECURE === 'true', auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? '' } : undefined });
  return { async send(m) { checkHost(host, env); await transport.sendMail({ from: env.SMTP_FROM, to: m.to, subject: m.subject, text: m.text, replyTo: m.replyTo }); } };
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// --- One-tap links ------------------------------------------------------------------------------------------------------------------

export type LinkAction = 'approve_routine' | 'approve_safe';
const WORDS: Record<LinkAction, string> = { approve_routine: 'Approve the routine items waiting for you', approve_safe: 'Approve the routine changes waiting for you' };

async function makeLink(dal: TenantDal, profileId: string, action: LinkAction, base: string, target: string | null, now: Date): Promise<string> {
  const secret = randomBytes(24).toString('hex');
  await dal.insert('digest_links', { id: randomUUID(), token_hash: sha256(secret), profile_id: profileId, action, target_id: target, expires_at: new Date(now.getTime() + LINK_EXPIRY_HOURS * 3_600_000).toISOString() });
  return `${base}/t/${dal.tenantId}.${secret}`;
}

type LinkRow = { id: string; profile_id: string; action: LinkAction; target_id: string | null; expires_at: Date | string; used_at: Date | string | null };

// Looks the link up. Nothing changes. Wrong, altered, used, expired, suspended or another person's role all look the same: not valid.
export async function openLink(db: Queryable, token: string, now = new Date()): Promise<{ dal: TenantDal; link: LinkRow; actor: Actor; what: string }> {
  const [tenantId, secret] = token.split('.');
  let dal: TenantDal;
  try { dal = new TenantDal(db, tenantId); } catch { throw new AccountError('This link is not valid.'); }
  const [link] = await dal.find<LinkRow>('digest_links', { token_hash: sha256(secret ?? '') });
  if (!link || link.used_at || new Date(link.expires_at) <= now) throw new AccountError('This link is not valid, has been used, or has expired.');
  const [profile] = await dal.find<{ id: string; status: string }>('profiles', { id: link.profile_id });
  const [member] = await dal.find<{ role: string }>('memberships', { profile_id: link.profile_id });
  // Only employees: an admin's actions need their sign-in and two-step check, so those open the app.
  if (!profile || profile.status !== 'active' || member?.role !== 'employee') throw new AccountError('This link is not valid, has been used, or has expired.');
  return { dal, link, what: WORDS[link.action], actor: { dal, profileId: link.profile_id, role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' } as Actor };
}

// The button: does the one thing, once, as that person, and audits it.
export async function useLink(db: Queryable, token: string, now = new Date()): Promise<string> {
  const { dal, link, actor, what } = await openLink(db, token, now);
  if (!(await dal.update('digest_links', { used_at: now.toISOString() }, { id: link.id, used_at: null as never }))) throw new AccountError('This link is not valid, has been used, or has expired.');
  if (link.action === 'approve_routine') await approveAllGeneral(actor);
  else await approveSafe(actor);
  await appendAudit(dal, { actor: link.profile_id, action: 'digest.link_used', entity: `digest_link:${link.id}`, after: { action: link.action } });
  return what;
}

// The plain changes this person may decide that carry no money, send nothing and that Jev was sure of (the same test as the Inbox's one-tap group).
// Checked again at the moment of the tap, so a card that changed since the email is left alone.
async function safeApprovals(a: Actor): Promise<ApprovalRow[]> {
  const out: ApprovalRow[] = [];
  for (const ap of await a.dal.find<ApprovalRow>('approvals')) if ((ap.status === 'pending' || ap.status === 'escalated') && bulkSafe(ap) && await canDecide(a, ap)) out.push(ap);
  return out;
}
async function approveSafe(a: Actor): Promise<number> {
  let n = 0;
  for (const ap of await safeApprovals(a)) { await approve(a, ap.id); n++; }
  return n;
}

// Friday: one line about the week, counted from what the platform recorded. Team level, no names, no values, and no minutes (what a minute is worth is the founder's call).
async function weeklyText(dal: TenantDal, now: Date): Promise<string> {
  if (now.getUTCDay() !== 5) return '';
  const since = new Date(now.getTime() - 7 * 86_400_000), handled = await handledSince(dal, since);
  const mail = (await dal.countActions(['mailbox.message_ingested'], since))['mailbox.message_ingested'] ?? 0;
  return handled || mail ? `Your week: ${handled} thing${handled === 1 ? ' was' : 's were'} handled${mail ? `, and ${mail} email${mail === 1 ? ' was' : 's were'} read for you` : ''}.` : '';
}

// --- The digest ----------------------------------------------------------------------------------------------------------------------

export interface Line { text: string; url: string; tap: boolean }

// This person's own items. Titles only: no prices, names or values go in an email.
export async function digestFor(a: Actor, base: string, now = new Date()): Promise<Line[]> {
  const lines: Line[] = [];
  const inbox = `${base}/inbox`;
  // Deadlines first, for admins (accounting helper): a missed one, then the ones coming up. The title and the date only, never an amount or a name.
  const dls = await deadlinesFor(a, now);
  for (const d of dls.slice(0, DEADLINES_IN_EMAIL)) lines.push({ text: d.late ? `MISSED: ${d.title}, was due ${d.due}` : `Due ${d.n === 0 ? 'today' : `in ${d.n} day${d.n === 1 ? '' : 's'}`} (${d.due}): ${d.title}`, url: `${base}/settings/money`, tap: false });
  if (dls.length > DEADLINES_IN_EMAIL) lines.push({ text: `${dls.length - DEADLINES_IN_EMAIL} more deadline${dls.length - DEADLINES_IN_EMAIL === 1 ? '' : 's'}`, url: `${base}/settings/money`, tap: false });
  // What the team did by itself in the last day (admins): counts by kind, never a name or a value. The owner's main check once more goes by itself.
  if (a.role === 'admin') {
    const since = now.getTime() - 86_400_000, log = await a.dal.find<{ action: string; at: Date | string; after: { kind?: string } | null }>('audit_log');
    const by = new Map<string, number>();
    for (const e of log) if (e.action === 'autopilot.done' && +new Date(e.at) >= since && e.after?.kind) by.set(e.after.kind, (by.get(e.after.kind) ?? 0) + 1);
    if (by.size) lines.push({ text: `In the last day your team did ${[...by.values()].reduce((x, y) => x + y, 0)} thing(s) by itself: ${[...by].map(([k, n]) => `${n} ${k.replace('_', ' ')}`).join(', ')}. You can stop any kind in Settings.`, url: `${base}/settings`, tap: false });
    const odd = [...new Set(log.filter((e) => e.action === 'autopilot.unsteady' && +new Date(e.at) >= since).map((e) => e.after?.kind).filter(Boolean))];
    if (odd.length) lines.push({ text: `Stopped by itself because you kept changing or rejecting it: ${odd.join(', ')}. It starts again after you approve it cleanly.`, url: inbox, tap: false });
  }
  const safe = await safeApprovals(a);
  if (safe.length) lines.push({ text: `${safe.length} routine change${safe.length === 1 ? '' : 's'} to approve`, url: a.role === 'employee' ? await makeLink(a.dal, a.profileId, 'approve_safe', base, null, now) : inbox, tap: a.role === 'employee' });
  const memory = await memoryInbox(a);
  const routine = memory.filter((m) => m.routine);
  if (routine.length) lines.push({ text: `${routine.length} routine item${routine.length === 1 ? '' : 's'} to approve`, url: a.role === 'employee' ? await makeLink(a.dal, a.profileId, 'approve_routine', base, null, now) : inbox, tap: a.role === 'employee' });
  for (const m of memory.filter((x) => !x.routine)) lines.push({ text: m.change, url: inbox, tap: false }); // money, commitments, identity and the rest: sign in
  return lines.slice(0, 12 + Math.min(dls.length, DEADLINES_IN_EMAIL + 1));
}

const GREETING = 'Here is what is waiting for you. It is all in your Inbox too.';
export function digestText(lines: Line[], week = ''): string {
  return [lines.length ? GREETING : 'Here is your week.', '', ...lines.map((l) => `- ${l.text}\n  ${l.tap ? 'One tap: ' : 'Open: '}${l.url}`), '', ...(week ? [week, ''] : []), 'You get this once a day, only when something is waiting.'].join('\n');
}

const today = (d: Date) => d.toISOString().slice(0, 10);

// One email per person per day, only when something is waiting, only to active members of that organisation.
export async function sendDigests(db: Queryable, tenantId: string, sender: Sender, base: string, now = new Date()): Promise<number> {
  const dal = new TenantDal(db, tenantId);
  const sentToday = new Set((await dal.find<{ action: string; entity: string; at: Date | string }>('audit_log')).filter((e) => e.action === 'digest.sent' && today(new Date(e.at)) === today(now)).map((e) => e.entity));
  let n = 0;
  for (const p of await dal.find<{ id: string; email: string; status: string }>('profiles')) {
    if (p.status !== 'active' || sentToday.has(`profile:${p.id}`)) continue;
    const [m] = await dal.find<{ role: 'admin' | 'employee' }>('memberships', { profile_id: p.id });
    const a = { dal, profileId: p.id, role: m?.role ?? 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' } as Actor;
    const lines = await digestFor(a, base, now), week = await weeklyText(dal, now);
    if (!lines.length && !week) continue;
    await sender.send({ to: p.email, subject: lines.length ? `${lines.length} thing${lines.length === 1 ? '' : 's'} waiting for you` : 'Your week: what got done', text: digestText(lines, week) });
    await appendAudit(dal, { actor: 'system:digest', action: 'digest.sent', entity: `profile:${p.id}`, after: { items: lines.length } }); // the count, never the words
    n++;
  }
  return n;
}

// Checks every 15 minutes; each person gets at most one a day, from DIGEST_HOUR_UTC on. ponytail: one process, one timer.
export function startDigests(db: Queryable, sender: Sender, base: string): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy || new Date().getUTCHours() < DIGEST_HOUR_UTC) return;
    busy = true;
    (async () => { for (const t of await listTenantIds(db)) await sendDigests(db, t, sender, base).catch(() => 0); })().catch(() => {}).finally(() => { busy = false; });
  }, 15 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
