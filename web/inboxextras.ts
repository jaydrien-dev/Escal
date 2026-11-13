import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// Inbox patterns (founder, 13 Nov 2026): snooze chips (a card the person cannot deal with now comes back later, never lost), and a "while you were away" strip (what the helpers did,
// from records, newest first). Snoozing hides a card until a time and then it is simply there again; nothing is decided or deleted. No form cards here: a question to a person lives in the chat.
export const SNOOZES = ['tomorrow', 'monday', 'nextweek'] as const;
export type SnoozeWhen = (typeof SNOOZES)[number];

/** When a snooze ends, from now: the next morning, the next Monday, or a week on (all 08:00 UTC; a person's own time zone is not modelled yet). */
export function snoozeUntil(when: SnoozeWhen, now = new Date()): Date {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()), D = 86_400_000, h = 8 * 3_600_000;
  if (when === 'tomorrow') return new Date(day + D + h);
  if (when === 'nextweek') return new Date(day + 7 * D + h);
  const toMonday = ((8 - now.getUTCDay()) % 7) || 7;
  return new Date(day + toMonday * D + h);
}

export async function snooze(a: Actor, kind: 'approval' | 'alert', refId: string, when: string, now = new Date()): Promise<void> {
  if (!(SNOOZES as readonly string[]).includes(when)) throw new AccountError('Choose when it should come back.');
  const until = snoozeUntil(when as SnoozeWhen, now);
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
    .map((x) => ({ at: +new Date(x.created_at), line: { when: x.created_at, text: `${x.agent}: ${String(x.result!.summary).replace(/\s+/g, ' ').slice(0, 110)}`, link: x.thread_id ? `/chat/t/${x.thread_id}` : null } }));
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
