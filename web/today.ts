import { openActions, type ActionRow, type Today } from '../agents/secretary.ts';
import type { Actor } from '../accounts/accounts.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// What is on today, at the top of everyone's Inbox (the Secretary's daily brief): the calendar events of the connected calendars, the action items from
// meetings that belong to this person and are due soon, and the ones nobody owns yet. Counted from records, no model, nothing invented.
export interface TodayView { today: Today; unowned: ActionRow[] }
export async function todayView(a: Actor, today: Today): Promise<TodayView | null> {
  const unowned = (await openActions(a)).filter((x) => !x.owner_profile_id).slice(0, 5);
  return today.events.length || today.due.length || today.deadlines.length || unowned.length || today.connected ? { today, unowned } : null;
}

export function todayHtml(c: Ctx, v: TodayView): string {
  const form = (id: string, verb: string, key: string, cls = '') => `<form method="post" action="/inbox/action/${esc(id)}/${verb}" class="inline"><button${cls ? ` class="${cls}"` : ''}>${esc(t(c.lang, key))}</button></form>`;
  const events = v.today.events.length ? `<ul class="list">${v.today.events.map((e) => `<li>${esc(e.at)} · ${esc(e.title)}</li>`).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, v.today.connected ? 'today.noEvents' : 'today.noCalendar'))}</p>`;
  const due = v.today.due.length ? `<h3>${esc(t(c.lang, 'today.due'))}</h3><ul class="list">${v.today.due.map((x) => `<li>${x.overdue ? `<strong>${esc(t(c.lang, 'today.overdue'))}</strong> · ` : ''}${esc(x.task)} · ${esc(x.due)} ${form(x.id, 'done', 'today.done', 'primary')}</li>`).join('')}</ul>` : '';
  const dls = v.today.deadlines.length ? `<h3>${esc(t(c.lang, 'today.deadlines'))}</h3><ul class="list">${v.today.deadlines.map((d) => `<li>${d.late ? `<strong>${esc(t(c.lang, 'today.missed'))}</strong> · ` : ''}${esc(d.title)} <span class="muted">(${esc(d.due)} · ${esc(d.n === 0 ? t(c.lang, 'money.dl.today') : d.n < 0 ? t(c.lang, 'money.dl.ago', { n: -d.n }) : t(c.lang, 'money.dl.in', { n: d.n }))})</span></li>`).join('')}</ul><p class="muted"><a href="/settings/money">${esc(t(c.lang, 'today.deadlinesAll'))}</a></p>` : '';
  const free = v.unowned.length ? `<h3>${esc(t(c.lang, 'today.unowned'))}</h3><ul class="list">${v.unowned.map((x) => `<li>${esc(x.task)} <span class="muted">(${esc(x.source_lines)})</span> ${form(x.id, 'take', 'today.take')}</li>`).join('')}</ul>` : '';
  return `<details class="fold"${v.today.due.length || v.today.deadlines.length || v.unowned.length ? ' open' : ''}><summary>${esc(t(c.lang, 'today.title', { date: v.today.date }))}</summary>${events}${due}${dls}${free}<p class="muted">${esc(t(c.lang, 'today.note'))}</p></details>`;
}
