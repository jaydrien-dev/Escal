import type { PlanItem } from './plan.ts';
import { PUSH_SCRIPT } from './live.ts';
import type { ApprovalRow } from '../approvals/approvals.ts';
import { LANGS, LANG_NAMES, t, type Lang } from './i18n.ts';
import { alertActions } from './alertactions.ts';
import { awayStrip, snoozeChips, waitingChatsCard, type AwayLine } from './inboxextras.ts';
import { agentKey, bulkSafe, confidenceBand, groupInbox, moneyAtRisk, summaryLine } from './inbox.ts';
import { css } from './style.ts';
import { colour } from './tokens.ts';
import type { WorkCard } from '../workflows/shadow.ts';
import type { TaskCard } from '../workflows/tasks.ts';
import type { MemoryCard } from './tabs.ts';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ENTITIES[c]);

// Four tabs (founder, 8 and 14 Nov 2026): Inbox, Chat, Helpers, Settings. Memory and privacy, and the helpers and rules, are pages reached from Settings.
export const TABS = ['inbox', 'chat', 'helpers', 'settings'] as const;
export type Tab = (typeof TABS)[number] | 'business' | 'memory';

export interface Ctx { lang: Lang; path: string; waiting?: number; helpersNeed?: number; paused?: boolean; admin?: boolean }
export interface CardData { ap: ApprovalRow; workflow: string | null; names: Map<string, string> }

const THEME = colour('brand');
const LOCALE: Record<Lang, string> = { en: 'en-GB', ms: 'ms-MY', zh: 'zh-CN' };
export const when = (c: Ctx, d: Date | string) =>
  `${new Date(d).toLocaleString(LOCALE[c.lang], { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' })} UTC`;
export const human = (k: string) => { const s = k.replace(/_/g, ' '); return s[0].toUpperCase() + s.slice(1); };
const show = (v: unknown): string => v === null || v === undefined ? '—'
  : typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${human(k)}: ${show(x)}`).join(', ') : String(v);

export function page(c: Ctx, title: string, body: string, activeTab?: Tab): string {
  const active = activeTab === 'business' || activeTab === 'memory' ? 'settings' : activeTab; // those pages belong to Settings
  const nav = active === undefined ? '' : `<nav class="tabs" aria-label="${esc(t(c.lang, 'nav.label'))}">${TABS.map((x) =>
    `<a href="/${x}"${x === active ? ' aria-current="page"' : ''}>${esc(t(c.lang, `tab.${x}`))}${x === 'helpers' && c.helpersNeed ? ` <span class="count" aria-label="${esc(t(c.lang, 'helpers.needsYou', { n: c.helpersNeed }))}">${c.helpersNeed}</span>` : ''}${x === 'inbox' && c.waiting ? ` <span class="count" aria-label="${esc(t(c.lang, 'inbox.waiting', { n: c.waiting }))}">${c.waiting}</span>` : ''}</a>`).join('')}</nav>`;
  const langs = LANGS.map((l) => `<a href="${esc(c.path)}?lang=${l}" lang="${l}"${l === c.lang ? ' aria-current="true"' : ''}>${LANG_NAMES[l]}</a>`).join('');
  const out = active === undefined ? '' : `<form method="post" action="/logout"><button>${esc(t(c.lang, 'logout'))}</button></form>`;
  return `<!doctype html><html lang="${c.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${c.waiting ? `(${c.waiting}) ` : ''}${esc(title)} · ${esc(t(c.lang, 'badge.early'))}</title><link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="${esc(THEME)}"><style>${css}</style></head><body>`
    + `<a class="skip" href="#main">${esc(t(c.lang, 'skip'))}</a><div class="app${active ? ' has-nav' : ''}">${nav}<main id="main">`
    + `<div class="top"><p class="badge" role="status">${esc(t(c.lang, 'badge.early'))}</p></div>`
    + (c.paused ? `<div class="banner error" role="status"><p>${esc(t(c.lang, 'pause.banner'))}</p>${c.admin ? `<form method="post" action="/settings/pause/off"><button class="primary">${esc(t(c.lang, 'pause.resume'))}</button></form>` : ''}</div>` : '')
    + body
    + `<footer><p>${esc(t(c.lang, 'lang.label'))}: ${langs}</p>${process.env.SUPPORT_EMAIL ? `<p>${esc(t(c.lang, 'help.line', { email: process.env.SUPPORT_EMAIL }))}</p>` : ''}${out}</footer></main></div></body></html>`;
}

// `next` is where to go after signing in: only ever a path inside Settings (the return from Google's consent screen), so a person who comes back from Google
// without a session signs in once and the connection carries on instead of being lost.
export const loginPage = (c: Ctx, failed = false, next?: string) => page(c, t(c.lang, 'login.title'),
  `<h1>${esc(t(c.lang, 'login.title'))}</h1>${failed ? `<p class="banner error" role="alert">${esc(t(c.lang, 'login.error'))}</p>` : ''}${next ? `<p class="banner" role="status">${esc(t(c.lang, 'login.resume'))}</p>` : ''}`
  + `<form method="post" action="/login">${next ? `<input type="hidden" name="next" value="${esc(next)}">` : ''}<p><label>${esc(t(c.lang, 'login.email'))}<input name="email" type="email" autocomplete="username" required></label></p>`
  + `<p><label>${esc(t(c.lang, 'login.password'))}<input name="password" type="password" autocomplete="current-password" required></label></p>`
  + `<p><label>${esc(t(c.lang, 'login.code'))}<input name="code" inputmode="numeric" autocomplete="one-time-code"></label></p>`
  + `<button class="primary">${esc(t(c.lang, 'login.submit'))}</button></form>`);

// Joining by an invitation link: a name and a password, nothing else. The address comes from the invitation.
export const joinPage = (c: Ctx, code: string, error?: string) => page(c, t(c.lang, 'join.title'),
  `<h1>${esc(t(c.lang, 'join.title'))}</h1><p class="muted">${esc(t(c.lang, 'join.intro'))}</p>${error ? `<p class="banner error" role="alert">${esc(error)}</p>` : ''}`
  + `<form method="post" action="/join"><input type="hidden" name="code" value="${esc(code)}">`
  + `<p><label>${esc(t(c.lang, 'join.name'))}<input name="name" autocomplete="name" required></label></p>`
  + `<p><label>${esc(t(c.lang, 'login.password'))}<input name="password" type="password" autocomplete="new-password" required></label></p>`
  + `<p><label><input type="checkbox" name="consent" value="yes" required>${esc(t(c.lang, 'join.consent'))}</label></p>`
  + `<button class="primary">${esc(t(c.lang, 'join.submit'))}</button></form>`);

// A one-tap link: opening it only shows what it will do. The button does it, once.
export const linkPage = (c: Ctx, token: string, what?: string, error?: string) => page(c, t(c.lang, 'link.title'),
  `<h1>${esc(t(c.lang, 'link.title'))}</h1>` + (error ? `<p class="banner error" role="alert">${esc(error)}</p>` : '')
  + (what ? `<p class="summary">${esc(what)}</p><form method="post" action="/t/${esc(token)}"><button class="primary">${esc(t(c.lang, 'link.confirm'))}</button></form><p class="muted">${esc(t(c.lang, 'link.once'))}</p>` : ''));
export const linkDonePage = (c: Ctx, what: string) => page(c, t(c.lang, 'link.title'), `<h1>${esc(t(c.lang, 'link.done'))}</h1><p>${esc(what)}</p><p class="muted">${esc(t(c.lang, 'link.close'))}</p>`);

function agentName(c: Ctx, createdBy: string, names: Map<string, string>): string {
  const k = agentKey(createdBy);
  if (!k) return names.get(createdBy) ?? t(c.lang, 'agent.person');
  const named = t(c.lang, `agent.${k}`);
  return named === `agent.${k}` ? t(c.lang, 'agent.unknown') : named;
}

function pairList(heading: string, v: unknown): string {
  const rows: [string, unknown][] = v && typeof v === 'object' ? Object.entries(v) : [['', v]];
  return `<section><h3>${esc(heading)}</h3><dl>${rows.map(([k, x]) => `${k ? `<dt>${esc(human(k))}</dt>` : ''}<dd>${esc(show(x))}</dd>`).join('')}</dl></section>`;
}

function editForm(c: Ctx, ap: ApprovalRow): string {
  const after = ap.proposal.after;
  if (ap.kind !== 'change' || !after || typeof after !== 'object') return '';
  const fields = Object.entries(after).filter(([, v]) => typeof v === 'number' || typeof v === 'string');
  if (!fields.length) return '';
  return `<details><summary>${esc(t(c.lang, 'card.edit'))}</summary><form method="post" action="/approvals/${ap.id}/edit"><p>${esc(t(c.lang, 'card.editHint'))}</p>`
    + fields.map(([k, v]) => `<p><label>${esc(human(k))}<input name="f_${esc(k)}" value="${esc(v)}"${typeof v === 'number' ? ' type="number" step="any"' : ''} required></label></p>`).join('')
    + `<button class="primary">${esc(t(c.lang, 'card.save'))}</button></form></details>`;
}

function card(c: Ctx, d: CardData): string {
  const { ap } = d, p = ap.proposal;
  const risk = moneyAtRisk(ap), cur = (p.after as { currency?: string } | null)?.currency;
  const band = confidenceBand(p.confidence.score);
  const pct = typeof p.confidence.score === 'number' ? ` (${Math.round(p.confidence.score * 100)}%)` : '';
  const id = `c-${ap.id}`;
  return `<article class="card" aria-labelledby="${id}"><header><span>${esc(t(c.lang, 'inbox.from', { agent: agentName(c, ap.created_by, d.names) }))}</span>`
    + `<span>${esc(t(c.lang, 'inbox.deadline', { when: when(c, ap.deadline) }))}</span>`
    + (ap.status === 'escalated' ? `<span class="warn">${esc(t(c.lang, 'inbox.escalated'))}</span>` : '')
    + `<span>${esc(risk === null ? t(c.lang, 'inbox.noRisk') : t(c.lang, 'inbox.risk', { amount: `${risk.toFixed(2)}${cur ? ` ${cur}` : ''}` }))}</span></header>`
    + `<p class="summary" id="${id}">${esc(summaryLine(p.change))}</p>`
    + `<form method="post" class="actions"><button class="${p.suggested_action === 'reject' ? '' : 'primary'}" formaction="/approvals/${ap.id}/approve">${esc(t(c.lang, 'card.approve'))}</button>`
    + `<button class="${p.suggested_action === 'reject' ? 'primary' : 'danger'}" formaction="/approvals/${ap.id}/reject">${esc(t(c.lang, 'card.reject'))}</button></form>`
    + `<details><summary>${esc(t(c.lang, 'card.more'))}</summary>`
    + `<div class="pair">${pairList(t(c.lang, 'card.before'), p.before)}${pairList(t(c.lang, 'card.after'), p.after)}</div>`
    + `<p><span class="chip">${esc(t(c.lang, 'card.conf.label'))}: <strong>${esc(t(c.lang, `card.conf.${band}`))}${esc(pct)}</strong></span> · `
    + `<a href="${esc(p.source.link)}">${esc(t(c.lang, 'card.source'))}</a></p>`
    + `<form method="post" class="actions"><label>${esc(t(c.lang, 'card.note'))}<input name="note"></label>`
    + `<button formaction="/approvals/${ap.id}/approve">${esc(t(c.lang, 'card.approve'))}</button>`
    + `<button class="danger" formaction="/approvals/${ap.id}/reject">${esc(t(c.lang, 'card.reject'))}</button></form></details>`
    + editForm(c, ap)
    + `<details><summary>${esc(t(c.lang, 'card.details'))}</summary><dl>`
    + `<dt>${esc(t(c.lang, 'card.suggested', { action: t(c.lang, `card.action.${p.suggested_action}`) }))}</dt><dd>${esc(p.change)}</dd>`
    + `<dt>${esc(t(c.lang, 'card.conf.why'))}</dt><dd>${esc(p.confidence.reason)}</dd>`
    + `<dt>${esc(t(c.lang, 'card.workflow'))}</dt><dd>${esc(d.workflow ?? '—')}</dd><dt>${esc(t(c.lang, 'card.step'))}</dt><dd>${esc(human(ap.step))}</dd>`
    + `<dt>${esc(t(c.lang, 'card.escalation'))}</dt><dd>${esc(t(c.lang, ap.escalate_to === 'admin' ? 'card.escalation.admin' : 'card.escalation.person'))}</dd></dl>`
    + `<p><a href="/approvals/${ap.id}/audit">${esc(t(c.lang, 'card.audit'))}</a></p></details>${snoozeChips(c, 'approval', ap.id)}</article>`;
}

export type Flash = { kind: string; id: string } | { error: string } | { ok: string };
export interface AlertCard { id: string; key?: string; agent: string; summary: string; reason: string; link: string | null; draft: string | null; lane: 'decide' | 'work' | 'notes'; urgent: boolean }
export interface InboxExtras { memory: MemoryCard[]; offer: boolean; whileAway?: AwayLine[]; waitingChats?: { id: string; title: string; question: string }[]; alerts?: AlertCard[]; handled?: number; plan?: PlanItem[]; goals?: { ok: number; total: number } | null; found?: { mail: number; clients: number; prices: number } | null; work?: WorkCard[]; tasks?: TaskCard[]; admin?: boolean; all?: boolean; one?: boolean; at?: number; away?: { key: string; n: number }[]; next?: { step: string; at: string; done: number; of: number }; ownerHtml?: (c: Ctx) => string }

const TIERS = ['money', 'commitments', 'identity', 'general'];
function memoryCard(c: Ctx, m: MemoryCard): string {
  const tier = m.needsTier ? `<p><label>${esc(t(c.lang, 'inbox.mem.tier'))}<select name="tier" required><option value="">${esc(t(c.lang, 'inbox.mem.chooseTier'))}</option>${TIERS.map((x) => `<option value="${x}">${esc(t(c.lang, `tier.${x}`))}</option>`).join('')}</select></label></p>` : '';
  const act = `/inbox/memory/${m.id}`;
  const body = m.kind === 'conflict' && m.keepIds
    ? `<form method="post" class="actions">${tier}<button class="primary" formaction="${act}/keep" name="keep" value="${m.keepIds[0]}">${esc(t(c.lang, 'inbox.mem.keepNew'))}</button>`
      + `<button class="primary" formaction="${act}/keep" name="keep" value="${m.keepIds[1]}">${esc(t(c.lang, 'inbox.mem.keepCurrent'))}</button></form>`
    : m.kind === 'tidy_up'
      ? `<form method="post" class="actions"><button class="primary" formaction="${act}/archive">${esc(t(c.lang, 'inbox.mem.archive'))}</button><button formaction="${act}/keepit">${esc(t(c.lang, 'inbox.mem.keepIt'))}</button></form>`
    : m.kind === 'affected_by_correction'
      ? `<p>${esc(t(c.lang, 'inbox.mem.affected'))}</p><form method="post" class="actions">${(['requote', 'resend', 'no_action'] as const).map((x) =>
        `<button formaction="${act}/affected" name="action" value="${x}">${esc(t(c.lang, `inbox.mem.${x === 'no_action' ? 'noAction' : x}`))}</button>`).join('')}</form>`
      : `<form method="post" class="actions">${tier}<label>${esc(t(c.lang, 'card.note'))}<input name="note"></label>`
        + `<button class="primary" formaction="${act}/approve">${esc(t(c.lang, 'card.approve'))}</button><button class="danger" formaction="${act}/reject">${esc(t(c.lang, 'card.reject'))}</button></form>`;
  const pick = m.kind === 'memory_approval' && !m.needsTier ? `<label class="muted"><input type="checkbox" name="id" value="${m.id}" form="memsel"> ${esc(t(c.lang, 'inbox.mem.select'))}</label>` : '';
  return `<article class="card"><header><span>${esc(t(c.lang, 'inbox.mem.kind'))}</span>${pick}</header><p class="summary">${esc(summaryLine(m.change))}</p>`
    + `<div class="pair">${pairList(t(c.lang, m.kind === 'conflict' ? 'inbox.mem.current' : 'card.before'), m.before)}${pairList(t(c.lang, m.kind === 'conflict' ? 'inbox.mem.new' : 'card.after'), m.after)}</div>`
    + (m.source ? `<p><a href="${esc(m.source)}">${esc(t(c.lang, 'card.source'))}</a></p>` : '') + body + '</article>';
}

// The three kinds of one-tap question from Session 13C. Answers go to /inbox/work/<id>/<answer>.
function workCard(c: Ctx, w: WorkCard): string {
  const act = (v: string, key: string, primary = false) => `<button${primary ? ' class="primary"' : ''} formaction="/inbox/work/${w.id}/${v}">${esc(t(c.lang, key))}</button>`;
  const buttons = w.kind === 'job_question' ? (w.options ?? []).map((o) => `<button${o.value === 'new' ? '' : ' class="primary"'} formaction="/inbox/work/${w.id}/${o.value}">${esc(o.label)}</button>`).join('')
    : w.kind === 'step_question' ? act('yes', 'inbox.work.yes', true) + act('not_sure', 'inbox.work.notSure')
    : w.kind === 'done_by_hand' ? act('yes', 'inbox.work.normal', true) + act('no', 'inbox.work.unusual')
    : act('mine', 'inbox.work.mine', true) + act('theirs', 'inbox.work.theirs') + act('both', 'inbox.work.both') + (w.undecided ? act('same', 'inbox.work.same') : '');
  // The plan page: every step already counts as right; tick only what needs changing.
  const steps = w.kind === 'step_question'
    ? `<ul class="list">${w.steps.map((x) => `<li><label><input type="checkbox" name="change" value="${esc(x.id)}">${esc(x.label)}</label><br><span class="muted">${esc(x.evidence ?? t(c.lang, 'inbox.work.noEvidence'))}</span></li>`).join('')}</ul>`
      + (w.more ? `<p class="muted">${esc(t(c.lang, 'inbox.work.more', { n: w.more }))}</p>` : '') : '';
  return `<article class="card"><header><span>${esc(t(c.lang, `inbox.work.kind.${w.kind}`))}</span></header><p class="summary">${esc(w.change)}</p>`
    + (w.mine ? `<p><strong>${esc(t(c.lang, 'inbox.work.proposal'))}</strong></p><pre>${esc(w.mine)}</pre>` : '')
    + (w.source ? `<p><a href="${esc(w.source)}">${esc(t(c.lang, w.kind === 'done_by_hand' ? 'card.source' : 'inbox.work.done'))}</a></p>` : '')
    + `<form method="post" class="actions">${steps}${buttons}</form></article>`;
}

// A step a person does (Session 13D): what the platform prepared, what shows it is done, and one form to say so. If the platform found
// something that looks like the work but was not sure, it asks that first. Admin options (skip, finish without proof) are folded away.
// An alert a helper's recurring check raised: who, what, why it matters, any prepared text, and two plain buttons. Nothing here sends or changes anything.
function alertCard(c: Ctx, x: AlertCard): string {
  const post = (verb: string) => `/inbox/alert/${x.id}/${verb}`;
  return `<article class="card"><header><span>${esc(t(c.lang, 'inbox.from', { agent: t(c.lang, `agent.${x.agent}`) }))}</span>${x.urgent ? `<span class="warn">${esc(t(c.lang, 'inbox.alert.urgent'))}</span>` : ''}</header>`
    + `<p class="summary">${esc(x.summary)}</p><p class="muted">${esc(x.reason)}</p>`
    + (x.draft ? `<pre>${esc(x.draft)}</pre>` : '') + (x.link ? `<p><a href="${esc(x.link)}">${esc(t(c.lang, 'inbox.alert.open'))}</a></p>` : '') + alertActions(c, { id: x.id, key: x.key ?? '', link: x.link })
    + `<form method="post" class="actions"><button class="primary" formaction="${post('done')}">${esc(t(c.lang, 'inbox.alert.done'))}</button><button formaction="${post('snooze')}">${esc(t(c.lang, 'inbox.alert.snooze'))}</button><button formaction="${post('dismiss')}">${esc(t(c.lang, 'inbox.alert.dismiss'))}</button></form></article>`;
}

function taskCard(c: Ctx, k: TaskCard, admin: boolean): string {
  const post = (verb: string) => `/inbox/task/${k.id}/${verb}`;
  const ask = k.candidate
    ? `<p>${esc(t(c.lang, 'inbox.task.candidate'))} <a href="${esc(k.candidate)}">${esc(t(c.lang, 'card.source'))}</a></p><form method="post" class="actions"><button class="primary" formaction="${post('candidate')}" name="answer" value="yes">${esc(t(c.lang, 'inbox.task.yes'))}</button><button formaction="${post('candidate')}" name="answer" value="no">${esc(t(c.lang, 'inbox.task.no'))}</button></form>` : '';
  return `<article class="card"><header><span>${esc(t(c.lang, `inbox.task.${k.mode}`))}</span><span>${esc(t(c.lang, 'inbox.task.due', { when: when(c, k.due) }))}</span>${k.overdue ? ` <span class="tag paused">${esc(t(c.lang, 'inbox.task.overdue'))}</span>` : ''}</header>`
    + `<p class="summary">${esc(k.label)}</p>`
    + (k.prepared ? `<p><strong>${esc(t(c.lang, 'inbox.task.prepared'))}</strong></p><pre>${esc(k.prepared)}</pre>` : '')
    + `<p class="muted">${esc(t(c.lang, 'inbox.task.proof', { what: k.proof.join(', ') }))}</p>${ask}`
    + `<form method="post" action="${post('done')}" enctype="multipart/form-data"><p><label>${esc(t(c.lang, 'inbox.task.note'))}<textarea name="note" maxlength="2000"></textarea></label></p><p><input type="file" name="file"></p><button class="primary">${esc(t(c.lang, 'inbox.task.done'))}</button></form>`
    + (admin ? `<details><summary>${esc(t(c.lang, 'inbox.task.admin'))}</summary><form method="post" action="${post('override')}"><p><label>${esc(t(c.lang, 'inbox.task.reason'))}<input name="reason" required maxlength="500"></label></p><div class="actions"><button name="how" value="skipped">${esc(t(c.lang, 'inbox.task.skip'))}</button><button class="danger" name="how" value="done">${esc(t(c.lang, 'inbox.task.noProof'))}</button></div></form></details>` : '')
    + '</article>';
}

export function inboxPage(c: Ctx, items: CardData[], flash?: Flash, extra: InboxExtras = { memory: [], offer: false }): string {
  const by = new Map(items.map((i) => [i.ap.id, i]));
  const banner = !flash ? '' : 'ok' in flash ? `<p class="banner" role="status">${esc(flash.ok)}</p>` : 'error' in flash ? `<p class="banner error" role="alert">${esc(flash.error)}</p>`
    : `<p class="banner" role="status">${esc(t(c.lang, `done.${flash.kind}`))} <a href="/approvals/${esc(flash.id)}/audit">${esc(t(c.lang, 'card.audit'))}</a></p>`;
  // With several previews waiting, the plan card holds them (one tick box each, one button), so they are not shown a second time as single cards.
  const planned = (extra.plan ?? []).length >= 2 ? extra.plan! : [];
  const planIds = new Set(planned.map((p) => p.approvalId));
  const rows = groupInbox(items.filter((i) => !planIds.has(i.ap.id)).map((i) => i.ap)).map((g) => {
    const cards = g.items.map((ap) => card(c, by.get(ap.id)!));
    if (cards.length === 1) return cards[0];
    const first = by.get(g.items[0].id)!;
    return `<article class="card"><header><span>${esc(t(c.lang, 'inbox.group', { n: cards.length, agent: agentName(c, first.ap.created_by, first.names) }))}</span>`
      + `<span>${esc(t(c.lang, 'inbox.deadline', { when: when(c, new Date(g.deadline)) }))}</span></header>`
      + `<p class="summary">${esc(summaryLine(first.ap.proposal.change))}</p>`
      + (g.items.every(bulkSafe) ? `<form method="post" action="/approvals/approve-group" class="actions">${g.items.map((x) => `<input type="hidden" name="id" value="${x.id}">`).join('')}<button class="primary">${esc(t(c.lang, 'inbox.approveGroup', { n: cards.length }))}</button></form>` : '')
      + `<details><summary>${esc(t(c.lang, 'inbox.showAll', { n: cards.length }))}</summary>${cards.join('')}</details></article>`;
  });
  const waiting = items.length + (extra.waitingChats?.length ?? 0) + extra.memory.length + (extra.alerts?.length ?? 0) + (extra.work?.length ?? 0) + (extra.tasks?.length ?? 0) + (extra.offer ? 1 : 0);
  c.waiting = waiting; // the tab title and the Inbox tab show the same number
  const next = extra.next ? `<article class="card"><header><span>${esc(t(c.lang, 'inbox.next', { done: extra.next.done, of: extra.next.of }))}</span></header><p class="summary">${esc(t(c.lang, `onb.${extra.next.step}`))}</p><p><a class="btn primary" href="${extra.next.at}">${esc(t(c.lang, 'inbox.next.go'))}</a></p></article>` : '';
  // Nothing waiting is a result, not an error: say so, and say what got done without the person.
  const clear = `<article class="card clear"><p class="summary">${esc(t(c.lang, 'inbox.allClear'))}</p>${extra.handled ? `<p>${esc(t(c.lang, 'inbox.handled', { n: extra.handled }))}</p>` : ''}`
    + (extra.admin ? `<p><a href="/settings/activity">${esc(t(c.lang, 'activity.link'))}</a></p>` : '')
    + ((extra.away ?? []).length ? `<p class="muted">${esc(t(c.lang, 'inbox.away'))}</p><ul class="list">${extra.away!.map((x) => `<li>${esc(t(c.lang, x.key, { n: x.n }))}</li>`).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, 'inbox.empty'))}</p>`) + '</article>';
  // Three quiet lanes instead of one stack: decisions first, then questions and to-dos, then notes and tidy-ups. Same cards, same buttons; only the grouping changed.
  const alerts = extra.alerts ?? [];
  const mem = extra.memory, quiet = (m: MemoryCard) => !!m.routine || m.kind === 'tidy_up';
  const bulk = (n: number, key: string, action: string, btn: string) => `<article class="card"><p class="summary">${esc(t(c.lang, key, { n }))}</p><form method="post" action="${action}" class="actions"><button class="primary">${esc(t(c.lang, btn))}</button></form></article>`;
  const outward = planned.filter((p) => p.outward).length;
  const planCard = planned.length ? `<article class="card"><header><span>${esc(t(c.lang, 'plan.title'))}</span></header><p class="summary">${esc(t(c.lang, 'plan.line', { n: planned.length }))}</p>`
    + `<form method="post" action="/inbox/plan/do"><ul class="list plan">${planned.map((p) => `<li><label><input type="checkbox" name="id" value="${esc(p.approvalId)}" checked> <strong>${esc(p.client)}</strong> ${esc(p.summary)}</label> <a href="/chat/t/${esc(p.threadId)}">${esc(t(c.lang, 'plan.read'))}</a></li>`).join('')}</ul>`
    + (outward ? `<p><span class="warn">${esc(t(c.lang, 'plan.sending', { n: outward }))}</span></p>` : `<p class="muted">${esc(t(c.lang, 'plan.quiet'))}</p>`)
    + `<button class="primary">${esc(t(c.lang, 'plan.go'))}</button></form></article>` : '';
  const decide = [
    ...((extra.waitingChats ?? []).length ? [waitingChatsCard(c, extra.waitingChats!)] : []),
    ...(planCard ? [planCard] : []),
    ...(extra.offer ? [`<article class="card"><p class="summary">${esc(t(c.lang, 'inbox.mem.offer'))}</p><form method="post" action="/settings/offer/accept"><button class="primary">${esc(t(c.lang, 'members.accept'))}</button></form></article>`] : []),
    ...mem.filter((m) => !quiet(m)).map((m) => memoryCard(c, m)),
    ...rows,
    ...alerts.filter((x) => x.lane === 'decide').map((x) => alertCard(c, x)),
  ];
  const work = [...(extra.tasks ?? []).map((k) => taskCard(c, k, !!extra.admin)), ...(extra.work ?? []).map((w) => workCard(c, w)), ...alerts.filter((x) => x.lane === 'work').map((x) => alertCard(c, x))];
  const notes = [
    ...(mem.filter((m) => m.routine).length > 1 ? [bulk(mem.filter((m) => m.routine).length, 'inbox.mem.routineAll', '/inbox/memory/approve-routine', 'inbox.mem.approveRoutine')] : []),
    ...(mem.filter((m) => m.kind === 'tidy_up').length > 1 ? [bulk(mem.filter((m) => m.kind === 'tidy_up').length, 'inbox.mem.tidyAll', '/inbox/tidy/archive-all', 'inbox.mem.archiveAll')] : []),
    ...(mem.filter((m) => m.kind === 'memory_approval' && !m.needsTier).length > 1 ? [`<article class="card"><form id="memsel" method="post" action="/inbox/memory/approve-selected" class="actions"><button class="primary">${esc(t(c.lang, 'inbox.mem.approveSelected'))}</button></form>${extra.all ? '' : `<p><a href="/inbox?all=1">${esc(t(c.lang, 'inbox.mem.tickSome'))}</a></p>`}</article>`] : []),
    ...mem.filter(quiet).map((m) => memoryCard(c, m)),
    ...alerts.filter((x) => x.lane === 'notes').map((x) => alertCard(c, x)),
  ];
  const cards = [...decide, ...work, ...notes];
  const found = extra.found && extra.admin ? `<article class="card"><p class="summary">${esc(t(c.lang, 'inbox.found.title'))}</p><p>${esc(t(c.lang, 'inbox.found.line', { mail: extra.found.mail, clients: extra.found.clients, prices: extra.found.prices }))}</p>${cards.length ? `<p class="muted">${esc(t(c.lang, 'inbox.found.start'))}</p>` : ''}</article>` : '';
  // The overview: one tile per lane (tap to jump), a warm number when something is overdue or was passed on, and what got done without anyone.
  const hot = items.some((i) => i.ap.status === 'escalated') || alerts.some((x) => x.urgent);
  const doneN = (extra.away ?? []).reduce((s, x) => s + x.n, 0);
  const tile = (id: string, n: number, key: string, warn = false) => n ? `<a href="#${id}"${warn ? ' class="hot"' : ''}><b>${n}</b>${esc(t(c.lang, key))}</a>` : '';
  // One line that says whether anything is urgent: what was passed on, what is overdue, what a check marked urgent. Nothing else.
  const urgentN = items.filter((i) => i.ap.status === 'escalated').length + alerts.filter((x) => x.urgent).length + (extra.tasks ?? []).filter((k) => k.overdue).length;
  const goalsText = extra.goals && extra.goals.total ? t(c.lang, 'inbox.status.goals', { ok: extra.goals.ok, total: extra.goals.total }) : '';
  const statusLine = cards.length ? `<p class="status${urgentN ? ' hot' : ''}" role="status">${esc(t(c.lang, urgentN ? 'inbox.status.urgent' : 'inbox.status.calm', { n: urgentN }))}${goalsText ? ` · ${esc(goalsText)}` : ''}</p>` : goalsText ? `<p class="status" role="status">${esc(goalsText)}</p>` : '';
  const glance = cards.length ? `<nav class="glance" aria-label="${esc(t(c.lang, 'inbox.glance'))}">${tile('lane-decide', decide.length, 'inbox.glance.decide', hot)}${tile('lane-work', work.length, 'inbox.glance.work', (extra.tasks ?? []).some((k) => k.overdue))}${tile('lane-notes', notes.length, 'inbox.glance.notes')}${doneN ? `<span><b>${doneN}</b>${esc(t(c.lang, 'inbox.glance.done'))}</span>` : ''}</nav>` : '';
  const lane = (id: string, key: string, list: string[], lead = false) => list.length ? `<section class="lane${lead ? ' lead' : ''}" id="${id}" aria-labelledby="${id}-h"><h2 id="${id}-h">${esc(t(c.lang, key))}</h2>${list.join('')}</section>` : '';
  // "Go through one by one" keeps the laziness rule for people who prefer it: decide a card and the next one is there; "Not now" moves on without deciding.
  // An error shows everything, so the message sits next to what it is about.
  const one = cards.length > 1 && !!extra.one && !extra.all && !(flash && 'error' in flash);
  const at = cards.length ? ((extra.at ?? 0) % cards.length + cards.length) % cards.length : 0;
  const list = !cards.length ? clear : one
    ? `<p class="muted" role="status">${esc(t(c.lang, 'inbox.position', { i: at + 1, n: cards.length }))}</p>${cards[at]}`
      + `<p class="actions"><a class="btn" href="/inbox?at=${at + 1}">${esc(t(c.lang, 'inbox.notNow'))}</a><a href="/inbox?all=1">${esc(t(c.lang, 'inbox.showEvery', { n: cards.length }))}</a></p>`
    : lane('lane-decide', 'inbox.lane.decide', decide, true) + lane('lane-work', 'inbox.lane.work', work) + lane('lane-notes', 'inbox.lane.notes', notes)
      + (cards.length > 1 && !(flash && 'error' in flash) ? `<p><a href="/inbox?one=1">${esc(t(c.lang, 'inbox.oneByOne'))}</a></p>` : '');
  return page(c, t(c.lang, 'inbox.title'), `<div data-live-zone="inbox" data-live-topics="inbox,chat"><h1>${esc(t(c.lang, extra.admin ? 'inbox.title' : 'inbox.myday'))}</h1>${banner}${awayStrip(c, extra.whileAway ?? [])}${statusLine}${glance}${extra.ownerHtml ? extra.ownerHtml(c) : ''}${found}${next}${list}${cards.length > 1 ? `<p class="muted keys">${esc(t(c.lang, 'inbox.keys'))}</p>` : ''}</div><script>${PUSH_SCRIPT}</script>`, 'inbox');
}

export interface TrailEntry { action: string; actor: string; at: Date | string; after: Record<string, unknown> | null }

export function auditPage(c: Ctx, trail: TrailEntry[], names: Map<string, string>): string {
  const li = trail.map((e) => {
    const key = e.action.replace('approval.', '');
    const label = t(c.lang, ['created', 'approved', 'rejected', 'edited', 'escalated'].includes(key) ? `audit.${key}` : 'audit.other');
    const a = e.after ?? {};
    const detail = e.action === 'approval.created' && typeof a.change === 'string' ? `<p>${esc(a.change)}</p>`
      : (typeof a.reason === 'string' && a.reason ? `<p>${esc(t(c.lang, 'audit.note', { note: a.reason }))}</p>` : '')
        + (e.action === 'approval.edited' && a.after ? `<p>${esc(t(c.lang, 'audit.values', { values: show(a.after) }))}</p>` : '');
    return `<li><strong>${esc(label)}</strong> ${esc(t(c.lang, 'audit.by', { who: agentName(c, e.actor, names) }))}<br><span class="muted">${esc(when(c, e.at))}</span>${detail}</li>`;
  });
  return page(c, t(c.lang, 'audit.title'), `<h1>${esc(t(c.lang, 'audit.title'))}</h1>`
    + (li.length ? `<ol class="trail">${li.join('')}</ol>` : `<p>${esc(t(c.lang, 'audit.empty'))}</p>`)
    + `<p><a href="/inbox">${esc(t(c.lang, 'audit.back'))}</a></p>`, 'inbox');
}

export const sourcePage = (c: Ctx, filename: string, text?: string, copied = false) => page(c, t(c.lang, 'source.title'),
  `<h1>${esc(t(c.lang, 'source.title'))}</h1><p>${esc(t(c.lang, 'source.file', { name: filename }))}</p>`
  + (text === undefined ? `<p>${esc(t(c.lang, 'source.notShown'))}</p>` : `${copied ? `<p class="muted">${esc(t(c.lang, 'source.copied'))}</p>` : ''}<pre>${esc(text)}</pre>`)
  + `<p><a href="/inbox">${esc(t(c.lang, 'audit.back'))}</a></p>`, 'inbox');

export const errorPage = (c: Ctx, message: string, ref?: string) =>
  page(c, 'Error', `<p class="banner error" role="alert">${esc(message)}${ref ? ` <span class="muted">${esc(t(c.lang, 'error.ref', { ref }))}</span>` : ''}</p><p><a href="/inbox">${esc(t(c.lang, 'audit.back'))}</a></p>`, 'inbox');
