import type { ApprovalRow } from '../approvals/approvals.ts';
import { LANGS, LANG_NAMES, t, type Lang } from './i18n.ts';
import { agentKey, confidenceBand, groupInbox, moneyAtRisk, summaryLine } from './inbox.ts';
import { css } from './style.ts';
import type { MemoryCard } from './tabs.ts';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => ENTITIES[c]);

export const TABS = ['inbox', 'chat', 'business', 'memory', 'operations', 'settings'] as const;
export type Tab = (typeof TABS)[number];

export interface Ctx { lang: Lang; path: string }
export interface CardData { ap: ApprovalRow; workflow: string | null; names: Map<string, string> }

const LOCALE: Record<Lang, string> = { en: 'en-GB', ms: 'ms-MY', zh: 'zh-CN' };
export const when = (c: Ctx, d: Date | string) =>
  `${new Date(d).toLocaleString(LOCALE[c.lang], { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' })} UTC`;
export const human = (k: string) => { const s = k.replace(/_/g, ' '); return s[0].toUpperCase() + s.slice(1); };
const show = (v: unknown): string => v === null || v === undefined ? '—'
  : typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${human(k)}: ${show(x)}`).join(', ') : String(v);

export function page(c: Ctx, title: string, body: string, active?: Tab): string {
  const nav = active === undefined ? '' : `<nav class="tabs" aria-label="${esc(t(c.lang, 'nav.label'))}">${TABS.map((x) =>
    `<a href="/${x}"${x === active ? ' aria-current="page"' : ''}>${esc(t(c.lang, `tab.${x}`))}</a>`).join('')}</nav>`;
  const langs = LANGS.map((l) => `<a href="${esc(c.path)}?lang=${l}" lang="${l}"${l === c.lang ? ' aria-current="true"' : ''}>${LANG_NAMES[l]}</a>`).join('');
  const out = active === undefined ? '' : `<form method="post" action="/logout"><button>${esc(t(c.lang, 'logout'))}</button></form>`;
  return `<!doctype html><html lang="${c.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${esc(title)} · ${esc(t(c.lang, 'badge.early'))}</title><style>${css}</style></head><body>`
    + `<a class="skip" href="#main">${esc(t(c.lang, 'skip'))}</a><div class="app${active ? ' has-nav' : ''}">${nav}<main id="main">`
    + `<p class="badge" role="status">${esc(t(c.lang, 'badge.early'))}</p>${body}`
    + `<footer><p>${esc(t(c.lang, 'lang.label'))}: ${langs}</p>${out}</footer></main></div></body></html>`;
}

export const loginPage = (c: Ctx, failed = false) => page(c, t(c.lang, 'login.title'),
  `<h1>${esc(t(c.lang, 'login.title'))}</h1>${failed ? `<p class="banner error" role="alert">${esc(t(c.lang, 'login.error'))}</p>` : ''}`
  + `<form method="post" action="/login"><p><label>${esc(t(c.lang, 'login.email'))}<input name="email" type="email" autocomplete="username" required></label></p>`
  + `<p><label>${esc(t(c.lang, 'login.password'))}<input name="password" type="password" autocomplete="current-password" required></label></p>`
  + `<p><label>${esc(t(c.lang, 'login.code'))}<input name="code" inputmode="numeric" autocomplete="one-time-code"></label></p>`
  + `<button class="primary">${esc(t(c.lang, 'login.submit'))}</button></form>`);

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
    + `<div class="pair">${pairList(t(c.lang, 'card.before'), p.before)}${pairList(t(c.lang, 'card.after'), p.after)}</div>`
    + `<p><span class="chip">${esc(t(c.lang, 'card.conf.label'))}: <strong>${esc(t(c.lang, `card.conf.${band}`))}${esc(pct)}</strong></span> · `
    + `<a href="${esc(p.source.link)}">${esc(t(c.lang, 'card.source'))}</a></p>`
    + `<form method="post" class="actions"><label>${esc(t(c.lang, 'card.note'))}<input name="note"></label>`
    + `<button class="primary" formaction="/approvals/${ap.id}/approve">${esc(t(c.lang, 'card.approve'))}</button>`
    + `<button class="danger" formaction="/approvals/${ap.id}/reject">${esc(t(c.lang, 'card.reject'))}</button></form>`
    + editForm(c, ap)
    + `<details><summary>${esc(t(c.lang, 'card.details'))}</summary><dl>`
    + `<dt>${esc(t(c.lang, 'card.suggested', { action: t(c.lang, `card.action.${p.suggested_action}`) }))}</dt><dd>${esc(p.change)}</dd>`
    + `<dt>${esc(t(c.lang, 'card.conf.why'))}</dt><dd>${esc(p.confidence.reason)}</dd>`
    + `<dt>${esc(t(c.lang, 'card.workflow'))}</dt><dd>${esc(d.workflow ?? '—')}</dd><dt>${esc(t(c.lang, 'card.step'))}</dt><dd>${esc(human(ap.step))}</dd>`
    + `<dt>${esc(t(c.lang, 'card.escalation'))}</dt><dd>${esc(t(c.lang, ap.escalate_to === 'admin' ? 'card.escalation.admin' : 'card.escalation.person'))}</dd></dl>`
    + `<p><a href="/approvals/${ap.id}/audit">${esc(t(c.lang, 'card.audit'))}</a></p></details></article>`;
}

export type Flash = { kind: string; id: string } | { error: string } | { ok: string };
export interface InboxExtras { memory: MemoryCard[]; offer: boolean }

const TIERS = ['money', 'commitments', 'identity', 'general'];
function memoryCard(c: Ctx, m: MemoryCard): string {
  const tier = m.needsTier ? `<p><label>${esc(t(c.lang, 'inbox.mem.tier'))}<select name="tier" required><option value="">${esc(t(c.lang, 'inbox.mem.chooseTier'))}</option>${TIERS.map((x) => `<option value="${x}">${esc(t(c.lang, `tier.${x}`))}</option>`).join('')}</select></label></p>` : '';
  const act = `/inbox/memory/${m.id}`;
  const body = m.kind === 'conflict' && m.keepIds
    ? `<form method="post" class="actions">${tier}<button class="primary" formaction="${act}/keep" name="keep" value="${m.keepIds[0]}">${esc(t(c.lang, 'inbox.mem.keepNew'))}</button>`
      + `<button class="primary" formaction="${act}/keep" name="keep" value="${m.keepIds[1]}">${esc(t(c.lang, 'inbox.mem.keepCurrent'))}</button></form>`
    : m.kind === 'affected_by_correction'
      ? `<p>${esc(t(c.lang, 'inbox.mem.affected'))}</p><form method="post" class="actions">${(['requote', 'resend', 'no_action'] as const).map((x) =>
        `<button formaction="${act}/affected" name="action" value="${x}">${esc(t(c.lang, `inbox.mem.${x === 'no_action' ? 'noAction' : x}`))}</button>`).join('')}</form>`
      : `<form method="post" class="actions">${tier}<label>${esc(t(c.lang, 'card.note'))}<input name="note"></label>`
        + `<button class="primary" formaction="${act}/approve">${esc(t(c.lang, 'card.approve'))}</button><button class="danger" formaction="${act}/reject">${esc(t(c.lang, 'card.reject'))}</button></form>`;
  return `<article class="card"><header><span>${esc(t(c.lang, 'inbox.mem.kind'))}</span></header><p class="summary">${esc(summaryLine(m.change))}</p>`
    + `<div class="pair">${pairList(t(c.lang, m.kind === 'conflict' ? 'inbox.mem.current' : 'card.before'), m.before)}${pairList(t(c.lang, m.kind === 'conflict' ? 'inbox.mem.new' : 'card.after'), m.after)}</div>`
    + (m.source ? `<p><a href="${esc(m.source)}">${esc(t(c.lang, 'card.source'))}</a></p>` : '') + body + '</article>';
}

export function inboxPage(c: Ctx, items: CardData[], flash?: Flash, extra: InboxExtras = { memory: [], offer: false }): string {
  const by = new Map(items.map((i) => [i.ap.id, i]));
  const banner = !flash ? '' : 'ok' in flash ? `<p class="banner" role="status">${esc(flash.ok)}</p>` : 'error' in flash ? `<p class="banner error" role="alert">${esc(flash.error)}</p>`
    : `<p class="banner" role="status">${esc(t(c.lang, `done.${flash.kind}`))} <a href="/approvals/${esc(flash.id)}/audit">${esc(t(c.lang, 'card.audit'))}</a></p>`;
  const rows = groupInbox(items.map((i) => i.ap)).map((g) => {
    const cards = g.items.map((ap) => card(c, by.get(ap.id)!));
    if (cards.length === 1) return cards[0];
    const first = by.get(g.items[0].id)!;
    return `<article class="card"><header><span>${esc(t(c.lang, 'inbox.group', { n: cards.length, agent: agentName(c, first.ap.created_by, first.names) }))}</span>`
      + `<span>${esc(t(c.lang, 'inbox.deadline', { when: when(c, new Date(g.deadline)) }))}</span></header>`
      + `<p class="summary">${esc(summaryLine(first.ap.proposal.change))}</p>`
      + `<details><summary>${esc(t(c.lang, 'inbox.showAll', { n: cards.length }))}</summary>${cards.join('')}</details></article>`;
  });
  return page(c, t(c.lang, 'inbox.title'), `<h1>${esc(t(c.lang, 'inbox.title'))}</h1>${banner}<p class="muted">${esc(t(c.lang, 'inbox.intro'))}</p>`
    + (extra.offer ? `<article class="card"><p class="summary">${esc(t(c.lang, 'inbox.mem.offer'))}</p><form method="post" action="/settings/offer/accept"><button class="primary">${esc(t(c.lang, 'members.accept'))}</button></form></article>` : '')
    + extra.memory.map((m) => memoryCard(c, m)).join('')
    + (rows.length || extra.memory.length || extra.offer ? rows.join('') : `<p>${esc(t(c.lang, 'inbox.empty'))}</p>`), 'inbox');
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

export const sourcePage = (c: Ctx, filename: string, text?: string) => page(c, t(c.lang, 'source.title'),
  `<h1>${esc(t(c.lang, 'source.title'))}</h1><p>${esc(t(c.lang, 'source.file', { name: filename }))}</p>`
  + (text === undefined ? `<p>${esc(t(c.lang, 'source.notShown'))}</p>` : `<pre>${esc(text)}</pre>`)
  + `<p><a href="/inbox">${esc(t(c.lang, 'audit.back'))}</a></p>`, 'inbox');

export const errorPage = (c: Ctx, message: string, ref?: string) =>
  page(c, 'Error', `<p class="banner error" role="alert">${esc(message)}${ref ? ` <span class="muted">${esc(t(c.lang, 'error.ref', { ref }))}</span>` : ''}</p><p><a href="/inbox">${esc(t(c.lang, 'audit.back'))}</a></p>`, 'inbox');
