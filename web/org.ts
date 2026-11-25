import type { BusinessLine, OwnerCard } from '../accounts/portfolio.ts';
import { capLabel } from '../config/usage.ts';
import type { JoinAsk, JoinStatus, Member, OrgState } from '../accounts/accounts.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';

// Sign-up and the organisation page (founder, 17 Nov 2026). Short words, one thing per box.
const note = (kind: 'ok' | 'error', text?: string) => !text ? '' : kind === 'error' ? `<p class="banner error" role="alert">${esc(text)}</p>` : `<p class="banner" role="status">${esc(text)}</p>`;

/** Where someone with no account lands: email and password now, Google later. */
export function signupPage(c: Ctx, o: { error?: string; next?: string; name?: string; email?: string } = {}): string {
  const L = (k: string) => esc(t(c.lang, k));
  const next = o.next ? `<input type="hidden" name="next" value="${esc(o.next)}">` : '';
  return page(c, t(c.lang, 'signup.title'),
    `<div class="center-card"><h1>${L('signup.title')}</h1>${note('error', o.error)}`
    + `<button type="button" class="google" disabled aria-disabled="true">${L('signup.google')} <span class="muted">· ${L('signup.soon')}</span></button><p class="muted or">${L('signup.or')}</p>`
    + `<form method="post" action="/signup">${next}`
    + `<p><label>${L('join.name')}<input name="name" autocomplete="name" required value="${esc(o.name ?? '')}"></label></p>`
    + `<p><label>${L('login.email')}<input name="email" type="email" autocomplete="username" required value="${esc(o.email ?? '')}"></label></p>`
    + `<p><label>${L('signup.password')}<input name="password" type="password" autocomplete="new-password" minlength="10" required></label></p>`
    + `<p><label><input type="checkbox" name="consent" value="yes" required>${L('join.consent')}</label></p>`
    + `<button class="primary">${L('signup.submit')}</button></form>`
    + `<p class="muted">${L('signup.have')} <a href="/login${o.next ? `?next=${encodeURIComponent(o.next)}` : ''}">${L('signup.signin')}</a></p></div>`);
}

/** The two tabs of the Organisation page. The second one (all the business's settings) is for admins. */
export const orgTabs = (c: Ctx, cur: 'mybusiness' | 'overview' | 'settings' | 'memory', admin: boolean) => { const l = (href: string, id: string, key: string) => `<a href="${href}"${cur === id ? ' aria-current="page"' : ''}>${esc(t(c.lang, key))}</a>`; return `<nav class="seg orgtabs" aria-label="${esc(t(c.lang, 'tab.organisation'))}">${l('/mybusiness', 'mybusiness', 'tab.mybusiness')}${l('/organisation', 'overview', 'org.overview')}${admin ? l('/organisation/settings', 'settings', 'org.settingsTitle') : ''}${l('/memory', 'memory', 'tab.memory')}</nav>`; };

export interface OrgView { state: OrgState; join: JoinStatus; asks: JoinAsk[]; base: string; created?: boolean; prefill?: string; open?: 'create' | 'join' | 'leave'; members?: Member[]; now?: Date; warning?: boolean }

/** The organisation tab: not in one yet (make one or ask to join), or in one (its name, and for an admin the invite and who is waiting). */
export function organisationPage(c: Ctx, v: OrgView, n?: { ok?: string; error?: string }): string {
  const L = (k: string, vars?: Record<string, string | number>) => esc(t(c.lang, k, vars));
  const banner = note('error', n?.error) + note('ok', n?.ok);
  const asks = (v.asks.length ? `<h2>${L('org.requests')}</h2><ul class="list">${v.asks.map((r) => `<li><strong>${esc(r.name)}</strong> <span class="muted">${esc(r.email)}</span>`
    + ` <form method="post" action="/organisation/requests/${esc(r.id)}/approve" class="inline"><button class="primary">${L('org.accept')}</button></form>`
    + ` <form method="post" action="/organisation/requests/${esc(r.id)}/decline" class="inline"><button>${L('org.decline')}</button></form></li>`).join('')}</ul>` : '');
  const body = (() => {
    if (v.state.inOrg) {
      if (v.open === 'leave') {
        return `<div class="center-card"><h1>${L('org.leaveTitle', { name: v.state.name })}</h1><div class="card"><p>${L('org.leaveText')}</p>`
          + `<form method="post" action="/organisation/leave" class="actions"><button class="leave">${L('org.leave')}</button> <a class="btn" href="/organisation">${L('org.cancel2')}</a></form></div></div>`;
      }
      const link = v.state.code ? `${v.base}/organisation?code=${v.state.code}` : '';
      const invite = v.state.code ? `<section class="card invite"><h2>${L('org.invite')}</h2><p>${L('org.inviteLine')}</p>`
        + `<p class="field"><span class="muted">${L('org.link')}</span><br><input readonly aria-label="${L('org.link')}" value="${esc(link)}"></p>`
        + `<p class="field"><span class="muted">${L('org.codeLabel')}</span><br><strong class="joincode">${esc(v.state.code)}</strong></p>`
        + `<form method="post" action="/organisation/code" class="inline"><button>${L('org.newCode')}</button></form> <span class="muted">${L('org.newCodeNote')}</span></section>` : '';
      const ms = v.members ?? [], now = (v.now ?? new Date()).getTime();
      const act = (m: Member) => {
        if (m.status === 'suspended') return L('org.act.suspended');
        if (m.me) return L('org.act.now');
        if (!m.lastSeen) return L('org.act.never');
        const mins = (now - +m.lastSeen) / 60000;
        return mins < 5 ? L('org.act.now') : mins < 1440 ? L('org.act.today') : L('org.act.days', { n: Math.floor(mins / 1440) });
      };
      const people = ms.length ? `<h2>${L('org.members')}</h2><p class="muted">${L('org.count', { n: ms.length, admins: ms.filter((m) => m.role === 'admin').length })}</p><ul class="members">${ms.map((m) => `<li class="member${m.status === 'suspended' ? ' off' : ''}">`
        + `<span class="who"><strong>${esc(m.name)}</strong>${m.me ? ` <span class="muted">(${L('org.you')})</span>` : ''}${m.email ? `<br><span class="muted">${esc(m.email)}</span>` : ''}</span>`
        + `<span class="tag">${L(m.role === 'admin' ? 'org.role.admin' : 'org.role.member')}</span><span class="muted act">${act(m)}</span>${v.state.admin && !m.me ? `<span class="mact"><form method="post" action="/settings/members/${esc(m.id)}/role" class="inline"><input type="hidden" name="role" value="${m.role === 'admin' ? 'employee' : 'admin'}"><button>${L(m.role === 'admin' ? 'org.makeMember' : 'org.makeAdmin')}</button></form> <form method="post" action="/settings/members/${esc(m.id)}/${m.status === 'active' ? 'suspend' : 'reinstate'}" class="inline"><button${m.status === 'active' ? ' class="danger"' : ''}>${L(m.status === 'active' ? 'members.suspend' : 'members.reinstate')}</button></form></span>` : ''}</li>`).join('')}</ul>` : '';
      return (v.created ? `<h1>${L('org.created', { name: v.state.name })}</h1>` : `<h1>${esc(v.state.name)}</h1>`) + (v.warning ? `<p class="banner" role="status">${L('members.warning')}</p>` : '') + invite + asks + people
        + `<p class="leavebar"><a class="btn leave" href="/organisation?do=leave">${L('org.leave')}</a></p>`;
    }
    // Not in an organisation: say so in the middle, then two buttons. A button opens its form here, on this page.
    const head = `<h1>${L('org.none')}</h1><p class="muted">${L('org.noneHint')}</p>`;
    const back = `<p><a href="/organisation">${L('org.back')}</a></p>`;
    if (v.join === 'pending') {
      return `<div class="center-card">${head}<div class="card"><p class="summary">${L('org.sent')}</p><p>${L('org.waiting')}</p>`
        + `<form method="post" action="/organisation/cancel" class="inline"><button>${L('org.cancel')}</button></form></div></div>`;
    }
    const open = v.open ?? (v.prefill ? 'join' : undefined);
    if (open === 'create') {
      return `<div class="center-card">${head}<form method="post" action="/organisation/create" class="card"><h2>${L('org.create')}</h2>`
        + `<p><label>${L('org.name')}<input name="name" required minlength="2" maxlength="80"></label></p>`
        + `<p><label>${L('org.country')}<input name="country" maxlength="60"></label></p>`
        + `<p><label>${L('org.about')}<textarea name="about" rows="3" maxlength="600"></textarea></label></p>`
        + `<button class="primary">${L('org.createGo')}</button></form>${back}</div>`;
    }
    if (open === 'join') {
      return `<div class="center-card">${head}<form method="post" action="/organisation/join" class="card"><h2>${L('org.join')}</h2>${v.join === 'declined' ? `<p class="muted">${L('org.declined')}</p>` : ''}`
        + `<p><label>${L('org.codeLabel')}<input name="code" required minlength="8" maxlength="8" pattern="[A-Za-z0-9]{8}" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(v.prefill ?? '')}" placeholder="${L('org.codeHint')}"></label></p>`
        + `<button class="primary">${L('org.send')}</button></form>${back}</div>`;
    }
    return `<div class="center-card">${head}${v.join === 'declined' ? `<p class="muted">${L('org.declined')}</p>` : ''}<p class="choices"><a class="btn primary" href="/organisation?do=create">${L('org.create')}</a> <a class="btn" href="/organisation?do=join">${L('org.join')}</a></p></div>`;
  })();
  return page(c, t(c.lang, 'tab.organisation'), `${orgTabs(c, 'overview', v.state.admin)}${banner}${body}`, 'organisation');
}

/** All the businesses one person owns: one line each, the cards waiting across them, and a box to start another (Session 21). */
export function businessesPage(c: Ctx, v: { lines: BusinessLine[]; cards: OwnerCard[] }, n?: { ok?: string; error?: string }): string {
  const L = (k: string, vars?: Record<string, string | number>) => esc(t(c.lang, k, vars));
  const sw = (id: string, label: string) => `<form method="post" action="/businesses/switch/${esc(id)}" class="inline"><button>${label}</button></form>`;
  const rows = v.lines.map((b) => `<li class="card"><strong>${esc(b.name)}</strong>${b.current ? ` <span class="tag">${L('own.here')}</span>` : ''}`
    + `<br><span class="muted">${L('own.line', { clients: b.clients, waiting: b.needsYou, calls: b.calls, limit: capLabel(b.callLimit), minutes: b.minutes, mlimit: capLabel(b.minutesLimit) })}</span>${b.paused ? ` <span class="tag">${L('own.paused')}</span>` : ''}`
    + (b.milestones.length ? `<br><span class="muted">${L('own.reached')}: ${b.milestones.map((m) => L(`own.ms.${m}`)).join(' · ')}</span>` : '')
    + (b.current ? '' : ` ${sw(b.tenantId, L('own.open'))}`) + '</li>').join('');
  const cards = v.cards.length ? `<h2>${L('own.waiting')}</h2><ul class="list">${v.cards.map((k) => `<li><span class="tag">${esc(k.business)}</span> ${esc(k.text)} ${v.lines.find((b) => b.tenantId === k.tenantId)?.current ? `<a href="/inbox">${L('own.go')}</a>` : sw(k.tenantId, L('own.go'))}</li>`).join('')}</ul>` : `<p class="muted">${L('own.none')}</p>`;
  return page(c, t(c.lang, 'own.title'), `<h1>${L('own.title')}</h1>${note('error', n?.error)}${note('ok', n?.ok)}<ul class="list">${rows}</ul>${cards}`
    + `<section class="card"><h2>${L('own.new')}</h2><form method="post" action="/businesses/new"><p><label>${L('own.name')}<input name="name" required minlength="2" maxlength="80"></label></p><button class="primary">${L('own.start')}</button></form><p class="muted">${L('own.newNote')}</p></section>`, 'settings');
}
