import type { HelperView, HelpersView, JobLine } from '../agents/overview.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';
import { banner, btn, type Notice } from './tab-pages.ts';

// The Helpers tab (founder, 14 Nov 2026): what each helper is doing, what waits in its list and in what order, its numbered workers, what it does on its own and what needs a person.
// Calm by design: a helper that is fine shows one line; the rest opens only when a person asks. The Inbox and the chats do not repeat any of this.
const name = (c: Ctx, k: string) => t(c.lang, `helper.name.${k}`);
const ago = (c: Ctx, iso: string | null, now: number) => {
  if (!iso) return t(c.lang, 'helpers.notYet');
  const m = Math.max(0, Math.round((now - +new Date(iso)) / 60_000));
  return m < 1 ? t(c.lang, 'helpers.justNow') : m < 60 ? t(c.lang, 'helpers.minAgo', { n: m }) : m < 2880 ? t(c.lang, 'helpers.hoursAgo', { n: Math.round(m / 60) }) : t(c.lang, 'helpers.daysAgo', { n: Math.round(m / 1440) });
};
const PRI = ['', 'first', 'normal', 'later'] as const;

function waitingRow(c: Ctx, j: JobLine, canEdit: boolean): string {
  const act = (to: string, key: string, cls = '') => btn(c, key, `/helpers/job/${esc(j.id)}/${to}`, cls);
  return `<li>${j.priority === 1 ? `<span class="tag on">${esc(t(c.lang, 'helpers.pri.first'))}</span> ` : j.priority === 3 ? `<span class="tag">${esc(t(c.lang, 'helpers.pri.later'))}</span> ` : ''}${esc(j.goal)}`
    + (canEdit || j.mine ? ` <span class="snoozechips">${j.priority !== 1 ? act('first', 'helpers.doFirst') : ''}${j.priority !== 3 ? act('later', 'helpers.doLater') : ''}${j.priority !== 2 ? act('normal', 'helpers.doNormal') : ''}${act('drop', 'helpers.drop')}</span>` : '') + '</li>';
}
const doneRow = (c: Ctx, j: JobLine, now: number) => `<li>${esc(j.goal)}<br><span class="muted">${esc(j.summary ?? '')}${j.sources ? ` · ${esc(t(c.lang, 'helpers.sources', { n: j.sources }))}` : ''} · ${esc(ago(c, j.at, now))}</span>${j.thread ? ` <a href="/chat/t/${esc(j.thread)}">${esc(t(c.lang, 'helpers.openChat'))}</a>` : ''}</li>`;

function card(c: Ctx, h: HelperView, v: HelpersView, now: number): string {
  const tag = h.state === 'paused' ? 'paused' : h.state === 'working' ? 'on' : '';
  const busy = h.workers.filter((w) => w.job);
  const workers = `<ul class="list">${h.workers.map((w) => `<li><strong>${esc(name(c, h.agent))} ${w.n || ''}</strong> · ${w.job
    ? `${esc(w.job.goal)} <span class="muted">${esc(t(c.lang, 'helpers.since', { when: ago(c, w.job.at, now) }))}</span>` : `<span class="muted">${esc(t(c.lang, h.paused ? 'helpers.paused' : 'helpers.free'))}</span>`}</li>`).join('')}</ul>`;
  const needs = h.needsYou.length ? `<div class="banner error" role="status">${h.needsYou.map((j) => `<p>${esc(t(c.lang, 'helpers.didNotFinish'))}: ${esc(j.goal)}<br><span class="muted">${esc(j.summary ?? '')}</span></p>`).join('')}</div>` : '';
  const waiting = h.waiting.length ? `<details open><summary>${esc(t(c.lang, 'helpers.waiting', { n: h.waiting.length }))}</summary><ol class="list">${h.waiting.map((j) => waitingRow(c, j, v.admin)).join('')}</ol></details>` : '';
  const recent = h.recent.length ? `<details><summary>${esc(t(c.lang, 'helpers.recent', { n: h.recent.length }))}</summary><ul class="list">${h.recent.map((j) => doneRow(c, j, now)).join('')}</ul></details>` : '';
  const own = h.standing.length || h.noStanding
    ? `<details><summary>${esc(t(c.lang, 'helpers.own'))}</summary>${h.standing.length ? `<ul class="list">${h.standing.map((l) => `<li><strong>${esc(l.title)}</strong> <span class="tag${l.stopped ? ' paused' : l.on ? ' on' : ''}">${esc(t(c.lang, l.stopped ? 'loops.stopped' : l.on ? 'loops.on' : 'loops.off'))}</span>`
      + `${l.last ? ` <span class="muted">${esc(t(c.lang, 'helpers.lastLook', { when: ago(c, l.last, now) }))}</span>` : ''}<br><span class="muted">${esc(l.goal)} ${esc(t(c.lang, 'loops.reads', { what: l.reads.join(', ') || '-' }))}${l.usesModel ? ` · ${esc(t(c.lang, 'loops.usesModel'))}` : ''}${l.dismissed ? ` · ${esc(t(c.lang, 'loops.dismissed', { n: l.dismissed }))}` : ''}</span>`
      + (v.admin ? ` ${btn(c, l.stopped ? 'loops.turnBackOn' : l.on ? 'loops.turnOff' : 'loops.turnOn', `/helpers/loops/${l.id}/${l.on && !l.stopped ? 'off' : 'on'}`)}` : '') + '</li>').join('')}</ul>` : `<p class="muted">${esc(h.noStanding ?? '')}</p>`}</details>` : '';
  const give = `<details><summary>${esc(t(c.lang, 'helpers.give', { name: name(c, h.agent) }))}</summary><form method="post" action="/helpers/job"><input type="hidden" name="agent" value="${esc(h.agent)}">`
    + `<p><label class="sr" for="g-${esc(h.agent)}">${esc(t(c.lang, 'helpers.goal'))}</label><textarea id="g-${esc(h.agent)}" name="goal" rows="2" maxlength="2000" required placeholder="${esc(t(c.lang, 'helpers.goal'))}"></textarea></p>`
    + `<p>${[1, 2, 3].map((p) => `<label><input type="radio" name="priority" value="${PRI[p]}"${p === 2 ? ' checked' : ''}> ${esc(t(c.lang, `helpers.pri.${PRI[p]}`))}</label>`).join(' ')} <button class="primary">${esc(t(c.lang, 'helpers.add'))}</button></p></form>${h.agent === 'sales' ? btn(c, 'chase.look', '/helpers/chase') : ''}</details>`;
  const admin = v.admin ? `<details><summary>${esc(t(c.lang, 'helpers.manage'))}</summary><form method="post" action="/helpers/${esc(h.agent)}/workers" class="inline"><label>${esc(t(c.lang, 'helpers.workers'))} `
    + `<select name="n">${Array.from({ length: v.maxWorkers }, (_, i) => `<option${i + 1 === h.workerCount ? ' selected' : ''}>${i + 1}</option>`).join('')}</select></label> <button>${esc(t(c.lang, 'helpers.save'))}</button></form>`
    + `${btn(c, h.paused ? 'agents.resume' : 'agents.pause', `/helpers/${esc(h.agent)}/${h.paused ? 'resume' : 'pause'}`, h.paused ? 'primary' : '')}</details>` : '';
  return `<article class="card" aria-labelledby="h-${esc(h.agent)}"><header><span id="h-${esc(h.agent)}"><strong>${esc(name(c, h.agent))}</strong></span> <span class="tag${tag ? ` ${tag}` : ''}">${esc(t(c.lang, `helpers.state.${h.state}`))}</span>`
    + `${busy.length ? ` <span class="muted">${esc(t(c.lang, 'helpers.busyOf', { n: busy.length, of: h.workerCount }))}</span>` : ''}</header><p class="muted">${esc(h.does)}</p>`
    + needs + workers + waiting + recent + own + give + admin + '</article>';
}

export function helpersPage(c: Ctx, v: HelpersView, n?: Notice, now = Date.now()): string {
  const line = t(c.lang, 'helpers.summary', { working: v.working, waiting: v.waiting });
  return page(c, t(c.lang, 'tab.helpers'), `<h1>${esc(t(c.lang, 'tab.helpers'))}</h1>${banner(n)}`
    + `<p class="status${v.needs ? ' hot' : ''}" role="status">${esc(line)}${v.needs ? ` · ${esc(t(c.lang, 'helpers.needsYou', { n: v.needs }))}` : ''}</p>`
    + `<p class="muted">${esc(t(c.lang, 'helpers.background', { when: ago(c, v.lastPass, now) }))}${v.usage ? ` · ${esc(t(c.lang, 'helpers.usage', { calls: v.usage.calls, limit: v.usage.limit }))}${v.usage.minutes ? ` · ${esc(t(c.lang, 'helpers.computerUsage', { used: v.usage.minutes, limit: v.usage.minutesLimit }))}` : ''}${v.usage.stopped ? ` · ${esc(t(c.lang, 'helpers.limitHit'))}` : ''}` : ''}</p>`
    + v.helpers.map((h) => card(c, h, v, now)).join('') + `<p class="muted">${esc(t(c.lang, 'helpers.note'))} ${esc(t(c.lang, 'loops.cannot'))}</p>`, 'helpers');
}
