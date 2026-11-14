import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { utcOffsetMinutes } from '../workflows/usage.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// Inbox patterns (founder, 13 Nov 2026): snooze chips (a card the person cannot deal with now comes back later, never lost), and a "while you were away" strip (what the helpers did,
// from records, newest first). Snoozing hides a card until a time and then it is simply there again; nothing is decided or deleted. No form cards here: a question to a person lives in the chat.
export const SNOOZES = ['tomorrow', 'monday', 'nextweek'] as const;
export type SnoozeWhen = (typeof SNOOZES)[number];

/** When a snooze ends, from now: the next morning, the next Monday, or a week on (all 08:00 in the business's time zone, set in Settings; UTC until then). */
export function snoozeUntil(when: SnoozeWhen, now = new Date(), offsetMinutes = 0): Date {
  const local = new Date(now.getTime() + offsetMinutes * 60_000); // the clock on the wall where the business is
  const day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()), D = 86_400_000, h = 8 * 3_600_000, at = (n: number) => new Date(n - offsetMinutes * 60_000);
  if (when === 'tomorrow') return at(day + D + h);
  if (when === 'nextweek') return at(day + 7 * D + h);
  const toMonday = ((8 - local.getUTCDay()) % 7) || 7;
  return at(day + toMonday * D + h);
}

export async function snooze(a: Actor, kind: 'approval' | 'alert', refId: string, when: string, now = new Date()): Promise<void> {
  if (!(SNOOZES as readonly string[]).includes(when)) throw new AccountError('Choose when it should come back.');
  const until = snoozeUntil(when as SnoozeWhen, now, await utcOffsetMinutes(a.dal));
  const table = kind === 'approval' ? 'approvals' : 'loop_alerts';
  if (!(await a.dal.find(table, { id: refId })).length) throw new AccountError('That item does not exist.');
  await a.dal.insert('snoozes', { id: randomUUID(), kind, ref_id: refId, until: until.toISOString(), created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'inbox.snoozed', entity: `${kind}:${refId}`, after: { until: until.toISOString() } });
}

/** The ids hidden right now (a later snooze of the same item wins). */
export async function snoozedNow(a: Actor, now = new Date()): Promise<Set<string>> {
  const rows = (await a.dal.find<{ ref_id: string; until: string; created_at: string; created_by: string }>('snoozes')).filter((r) => r.created_by === a.profileId); // put off for ME, not for everyone
  const latest = new Map<string, { until: number; at: number }>();
  for (const r of rows) { const at = +new Date(r.created_at); if (!latest.has(r.ref_id) || at >= latest.get(r.ref_id)!.at) latest.set(r.ref_id, { until: +new Date(r.until), at }); }
  return new Set([...latest].filter(([, v]) => v.until > now.getTime()).map(([id]) => id));
}

export function snoozeChips(c: Ctx, kind: 'approval' | 'alert', id: string): string {
  return `<form method="post" action="/inbox/snooze/${kind}/${esc(id)}" class="snoozechips"><span class="muted">${esc(t(c.lang, 'snooze.later'))}</span> `
    + SNOOZES.map((w) => `<button name="when" value="${w}" class="chipbtn">${esc(t(c.lang, `snooze.${w}`))}</button>`).join(' ') + '</form>';
}

// --- while you were away -------------------------------------------------------------------------------------------------------------------
export interface AwayLine { when: string; text: string; link: string | null }
export async function whileAway(a: Actor, now = new Date(), limit = 6): Promise<AwayLine[]> {
  const since = now.getTime() - 24 * 3_600_000;
  const tasks = (await a.dal.find<{ agent: string; status: string; thread_id: string | null; result: { summary?: string } | null; created_at: string }>('agent_tasks'))
    .filter((x) => x.status === 'done' && +new Date(x.created_at) >= since && x.result?.summary)
    .map((x) => ({ at: +new Date(x.created_at), line: { when: x.created_at, text: `${x.agent}: ${String(x.result!.summary).replace(/\s+/g, ' ').slice(0, 110)}`, link: x.thread_id ? `/chat/t/${x.thread_id}` : '/helpers' } }));
  const portals = new Map((await a.dal.find<{ id: string; name: string }>('portals')).map((p) => [p.id, p.name]));
  const runs = (await a.dal.find<{ portal_id: string; status: string; thread_id: string | null; document_ids: string[]; finished_at: string | null; created_at: string }>('portal_runs'))
    .filter((x) => x.status === 'done' && +new Date(x.finished_at ?? x.created_at) >= since)
    .map((x) => ({ at: +new Date(x.finished_at ?? x.created_at), line: { when: x.finished_at ?? x.created_at, text: `${portals.get(x.portal_id) ?? 'A site'}: done, ${(x.document_ids ?? []).length} file(s) stored`, link: x.thread_id ? `/chat/t/${x.thread_id}` : null } }));
  return [...tasks, ...runs].sort((x, y) => y.at - x.at).slice(0, limit).map((x) => x.line);
}

export function awayStrip(c: Ctx, lines: AwayLine[]): string {
  if (!lines.length) return '';
  return `<details class="awaystrip"><summary>${esc(t(c.lang, 'awaystrip.title', { n: lines.length }))}</summary><ul class="list">${lines.map((l) => `<li>${l.link ? `<a href="${esc(l.link)}">${esc(l.text)}</a>` : esc(l.text)} <span class="muted">${esc(String(l.when).slice(11, 16))}</span></li>`).join('')}</ul></details>`;
}

/** A pointer to a chat where a helper is waiting for a person (the question itself is only in the chat). */
export function waitingChatsCard(c: Ctx, chats: { id: string; title: string; question: string }[]): string {
  return chats.map((x) => `<article class="card"><header><span>${esc(t(c.lang, 'waitchat.title'))}</span></header><p class="summary">${esc(x.question)}</p><p><a class="btn primary" href="/chat/t/${esc(x.id)}">${esc(t(c.lang, 'waitchat.go', { chat: x.title }))}</a></p></article>`).join('');
}

// --- back from away (founder, 14 Nov 2026: "handle it while I'm off") ---------------------------------------------------------------------------
// The "I'm away" setting hands a person's approvals to someone else for a while (an ordinary delegation). When it has ended, the person is welcomed back ONCE with what happened,
// counted from records only: what the other person decided for them (by name, with the one-line change), the mail that came in, and what is still waiting for a decision.
// Nothing here estimates anything, and "Got it" only hides it; it decides nothing.
export interface BackView { id: string; from: string; until: string; who: string; decided: { text: string; outcome: string }[]; decidedN: number; mail: number; clients: number; waiting: number }
export async function backFromAway(a: Actor, now = new Date()): Promise<BackView | null> {
  const mine = (await a.dal.find<{ id: string; delegate_id: string; expires_at: Date | string; revoked_at: Date | string | null; created_at: Date | string }>('delegations', { delegator_id: a.profileId }))
    .map((d) => ({ ...d, end: new Date(Math.min(+new Date(d.expires_at), d.revoked_at ? +new Date(d.revoked_at) : Infinity)) }))
    .filter((d) => d.end <= now && now.getTime() - +d.end < 14 * 86_400_000).sort((x, y) => +y.end - +x.end);
  const d = mine[0];
  if (!d) return null;
  if ((await a.dal.find<{ action: string; actor: string }>('audit_log', { entity: `delegation:${d.id}` })).some((e) => e.action === 'away.back_seen' && e.actor === a.profileId)) return null;
  const decided = (await a.dal.find<{ via_delegation: string | null; status: string; proposal: { change: string } }>('approvals')).filter((x) => x.via_delegation === d.id);
  const who = (await a.dal.find<{ id: string; name: string }>('profiles', { id: d.delegate_id }))[0]?.name ?? '';
  const since = new Date(d.created_at), got = await a.dal.countActions(['mailbox.message_ingested', 'client.opened_from_email'], since);
  const waiting = (await a.dal.find<{ status: string }>('approvals')).filter((x) => x.status === 'pending' || x.status === 'escalated').length;
  return { id: d.id, from: new Date(d.created_at).toISOString().slice(0, 10), until: d.end.toISOString().slice(0, 10), who, decidedN: decided.length,
    decided: decided.slice(0, 5).map((x) => ({ text: x.proposal.change.replace(/\s+/g, ' ').slice(0, 110), outcome: x.status })), mail: got['mailbox.message_ingested'] ?? 0, clients: got['client.opened_from_email'] ?? 0, waiting };
}
export async function seenBack(a: Actor, delegationId: string): Promise<void> {
  if (!(await a.dal.find('delegations', { id: delegationId, delegator_id: a.profileId })).length) throw new AccountError('That is not yours to dismiss.');
  await appendAudit(a.dal, { actor: a.profileId, action: 'away.back_seen', entity: `delegation:${delegationId}` });
}
export function backCard(c: Ctx, b: BackView): string {
  return `<article class="card"><header><span>${esc(t(c.lang, 'back.title'))}</span></header>`
    + `<p class="summary">${esc(t(c.lang, 'back.line', { from: b.from, until: b.until, who: b.who || '—', n: b.decidedN, mail: b.mail, clients: b.clients, waiting: b.waiting }))}</p>`
    + (b.decided.length ? `<ul class="list">${b.decided.map((x) => `<li>${esc(x.text)} <span class="muted">(${esc(x.outcome)})</span></li>`).join('')}</ul>` : '')
    + `<form method="post" action="/inbox/away/seen/${esc(b.id)}"><button class="primary">${esc(t(c.lang, 'back.ok'))}</button></form></article>`;
}
