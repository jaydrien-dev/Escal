import { getOrganisation } from '../accounts/organisation.ts';
import type { Actor } from '../accounts/accounts.ts';
import { LOST, stageList } from '../chat/clients.ts';
import { MIN_CLOSED_FOR_FIGURES, OLD_AFTER_DAYS } from '../config/asks.ts';
import { taskCounts } from '../workflows/tasks.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// The owner view (Session 13I): margin, exceptions, backlog and speed for the whole business, for admins, at the top of the Inbox.
// Honest by default: a figure that needs more data than exists says "not enough yet" and shows no number. Team level only: nothing here
// lists, ranks or divides work by person.
export interface OwnerView {
  margin: { quotes: number; below: number | null; threshold: number | null; belowClients: { name: string; href: string }[] };
  backlog: { stage: string; n: number; old: number }[];
  exceptions: { key: string; n: number; source: string; clients: { name: string; href: string }[] }[];
  speed: { closed: number; enough: boolean; medianDays: number | null };
}

const DAY = 86_400_000;

export async function ownerView(a: Actor, now = new Date()): Promise<OwnerView | null> {
  if (a.role !== 'admin') return null;
  const stages = await stageList(a);
  const last = stages[stages.length - 1]; // the last stage is the end of a client's journey
  const clients = await a.dal.find<{ id: string; type: string; stage: string | null }>('counterparties', { type: 'client' });
  const audit = await a.dal.find<{ action: string; entity: string; at: Date | string; after: { stage?: string } | null }>('audit_log');
  const at = (e: { at: Date | string }) => new Date(e.at).getTime();
  const created = new Map(audit.filter((e) => e.action === 'client.created').map((e) => [e.entity.slice(13), at(e)]));
  const closedAt = new Map<string, number>();
  for (const e of audit) if (e.action === 'client.stage_changed') { const id = e.entity.slice(13); if (e.after?.stage === last) closedAt.set(id, at(e)); else closedAt.delete(id); }

  const threshold = (((await getOrganisation(a))?.settings ?? {}) as { margin_threshold?: number | null }).margin_threshold ?? null;
  const quotes = (await a.dal.find<{ id: string; client_id: string; margin: string | number | null; status: string }>('quotes')).filter((q) => q.status !== 'rejected');
  const lowQuotes = threshold === null ? [] : quotes.filter((q) => q.margin !== null && Number(q.margin) < threshold);
  const below = threshold === null ? null : lowQuotes.length;
  // Every number links to the clients behind it: a client's own chat is the record (capped, grouped by client).
  const [names, threads] = await Promise.all([a.dal.find<{ id: string; name: string }>('counterparties', { type: 'client' }), a.dal.find<{ id: string; client_id: string | null }>('chat_threads')]);
  const links = (ids: string[]) => [...new Set(ids)].slice(0, 5).flatMap((id) => { const th = threads.find((x) => x.client_id === id); const n = names.find((x) => x.id === id); return th && n ? [{ name: n.name, href: `/chat/t/${th.id}/client` }] : []; });

  const live = clients.filter((c) => (c.stage ?? stages[0]) !== last && c.stage !== LOST);
  const backlog = stages.filter((s) => s !== last).map((s) => {
    const mine = live.filter((c) => (c.stage ?? stages[0]) === s);
    return { stage: s, n: mine.length, old: mine.filter((c) => created.has(c.id) && now.getTime() - created.get(c.id)! > OLD_AFTER_DAYS * DAY).length };
  });

  const escalated = (await a.dal.find<{ status: string }>('approvals', { status: 'escalated' })).length;
  const overdue = (await taskCounts(a.dal)).overdue;
  const unchecked = await a.dal.find<{ counterparty_id: string }>('client_payments', { status: 'awaiting_check' });
  // An ended price used on purpose is an exception for as long as that quote is live (a rejected quote drops out, so it disappears once resolved).
  const liveQuote = new Map(quotes.map((q) => [`quote:${q.id}`, q.client_id]));
  const endedQuotes = audit.filter((e) => e.action === 'quote.drafted' && liveQuote.has(e.entity) && ((e.after as { ended_prices_accepted?: string[] } | null)?.ended_prices_accepted?.length ?? 0) > 0).map((e) => liveQuote.get(e.entity)!);
  // Anything unlike the usual workflow needs a person (founder, 10 Nov 2026): an order check that did not match, a difference between the
  // workflow and what people did, and above all a question nobody has answered. An open question older than OLD_AFTER_DAYS is counted again as old.
  const mismatches = (await a.dal.find<{ status: string }>('approvals', { step: 'confirmation_compare' })).filter((x) => x.status === 'pending' || x.status === 'escalated').length;
  const open = await a.dal.find<{ kind: string; created_at: Date | string }>('inbox_items', { status: 'open' });
  const questions = open.filter((i) => ['step_question', 'job_question', 'done_by_hand'].includes(i.kind));
  const oldQuestions = questions.filter((i) => now.getTime() - new Date(i.created_at).getTime() > OLD_AFTER_DAYS * DAY).length;
  const differences = open.filter((i) => i.kind === 'shadow_difference').length;
  const exceptions = [
    { key: 'owner.exc.questions', n: questions.length, source: 'owner.src.inbox', clients: [] },
    { key: 'owner.exc.oldQuestions', n: oldQuestions, source: 'owner.src.inbox', clients: [] },
    { key: 'owner.exc.mismatch', n: mismatches, source: 'owner.src.orders', clients: [] },
    { key: 'owner.exc.differences', n: differences, source: 'owner.src.inbox', clients: [] },
    { key: 'owner.exc.escalated', n: escalated, source: 'owner.src.approvals', clients: [] },
    { key: 'owner.exc.overdue', n: overdue, source: 'owner.src.tasks', clients: [] },
    { key: 'owner.exc.payments', n: unchecked.length, source: 'owner.src.payments', clients: links(unchecked.map((p) => p.counterparty_id)) },
    { key: 'owner.exc.ended', n: endedQuotes.length, source: 'owner.src.quotes', clients: links(endedQuotes) },
  ].filter((x) => x.n > 0);

  const days = clients.filter((c) => closedAt.has(c.id) && created.has(c.id)).map((c) => (closedAt.get(c.id)! - created.get(c.id)!) / DAY).sort((x, y) => x - y);
  const enough = days.length >= MIN_CLOSED_FOR_FIGURES;
  const median = enough ? (days.length % 2 ? days[(days.length - 1) / 2] : (days[days.length / 2 - 1] + days[days.length / 2]) / 2) : null;
  return { margin: { quotes: quotes.length, below, threshold, belowClients: links(lowQuotes.map((q) => q.client_id)) }, backlog, exceptions, speed: { closed: days.length, enough, medianDays: median } };
}

export function ownerHtml(c: Ctx, v: OwnerView): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const margin = v.margin.quotes === 0 ? t(c.lang, 'owner.margin.none')
    : v.margin.threshold === null ? t(c.lang, 'owner.margin.noThreshold', { n: v.margin.quotes })
    : t(c.lang, 'owner.margin.line', { n: v.margin.quotes, below: v.margin.below ?? 0, pct: pct(v.margin.threshold) });
  const open = (l: { name: string; href: string }[]) => (l.length ? `<p class="muted">${l.map((x) => `<a href="${esc(x.href)}">${esc(x.name)}</a>`).join(' · ')}</p>` : '');
  const speed = v.speed.enough ? t(c.lang, 'owner.speed.line', { days: (v.speed.medianDays ?? 0).toFixed(1), n: v.speed.closed }) : t(c.lang, 'owner.speed.notEnough', { n: v.speed.closed, min: MIN_CLOSED_FOR_FIGURES });
  return `<details class="fold"><summary>${esc(t(c.lang, 'owner.title'))}</summary>`
    + `<h3>${esc(t(c.lang, 'owner.margin'))}</h3><p>${esc(margin)}</p>${open(v.margin.belowClients)}<p class="muted">${esc(t(c.lang, 'owner.margin.note'))}</p>`
    + `<h3>${esc(t(c.lang, 'owner.exceptions'))}</h3>` + (v.exceptions.length ? `<ul class="list">${v.exceptions.map((x) => `<li>${esc(t(c.lang, x.key, { n: x.n }))} <span class="muted">${esc(t(c.lang, 'owner.source', { src: t(c.lang, x.source) }))}</span>${open(x.clients)}</li>`).join('')}</ul>` : `<p>${esc(t(c.lang, 'owner.exc.none'))}</p>`)
    + `<h3>${esc(t(c.lang, 'owner.backlog'))}</h3><ul class="list">${v.backlog.map((b) => `<li>${esc(b.stage)}: ${b.n}${b.old ? ` · ${esc(t(c.lang, 'owner.old', { n: b.old, days: OLD_AFTER_DAYS }))}` : ''}</li>`).join('')}</ul>`
    + `<h3>${esc(t(c.lang, 'owner.speed'))}</h3><p>${esc(speed)}</p><p class="muted">${esc(t(c.lang, 'owner.teamOnly'))}</p></details>`;
}
