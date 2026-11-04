import { t } from './i18n.ts';
import { esc, page, when, type Ctx } from './pages.ts';

// Chat, Business and Settings (Session 12). Same rules as pages.ts: plain words, no code, escaped text, forms only.
export type Notice = { ok: string } | { error: string };
const banner = (n?: Notice) => !n ? '' : 'error' in n ? `<p class="banner error" role="alert">${esc(n.error)}</p>` : `<p class="banner" role="status">${esc(n.ok)}</p>`;
const agentName = (c: Ctx, k: string) => t(c.lang, `agent.${k}`);
const btn = (c: Ctx, key: string, action: string, cls = '', extra = '') => `<form method="post" action="${action}" class="inline">${extra}<button${cls ? ` class="${cls}"` : ''}>${esc(t(c.lang, key))}</button></form>`;
const field = (c: Ctx, key: string, input: string) => `<p><label>${esc(t(c.lang, key))}${input}</label></p>`;

// --- Chat -------------------------------------------------------------------------------------

export interface ChatView {
  messages: { role: 'user' | 'agent'; content: string; label: string | null; agent: string | null }[]; choose: boolean;
  threads: { id: string; title: string; agent: string | null }[]; current: { id: string | null; title: string | null; agent: string | null }; agents: string[];
}
const agentKey = (k: string) => (k === 'customer_service' ? 'service' : k); // the string keys say "service"

export function chatPage(c: Ctx, v: ChatView, n?: Notice): string {
  const base = v.current.id ? `/chat/t/${v.current.id}` : '/chat';
  const items = v.messages.map((m) => {
    const meta = m.role === 'user'
      ? `${t(c.lang, 'chat.you')}${m.agent ? ` · ${t(c.lang, 'chat.handledBy', { agent: agentName(c, agentKey(m.agent)) })}` : ''}`
      : t(c.lang, 'inbox.from', { agent: m.agent ? agentName(c, agentKey(m.agent)) : t(c.lang, 'chat.helper') });
    return `<li class="${m.role}"><p class="msg-meta">${esc(meta)}${m.label === 'unverified' ? ` · <strong>${esc(t(c.lang, 'chat.unverified'))}</strong>` : ''}</p><p class="msg-text">${esc(m.content)}</p></li>`;
  });
  const composer = v.choose
    ? `<form method="post" action="${base}/choose" class="actions"><p role="status">${esc(t(c.lang, 'chat.choose'))}</p>`
      + v.agents.map((k) => `<button class="primary" name="agent" value="${esc(k)}">${esc(agentName(c, agentKey(k)))}</button>`).join('') + '</form>'
    : `<form method="post" action="${base}/send">${field(c, 'chat.message', '<textarea name="text" required maxlength="4000"></textarea>')}<button class="primary">${esc(t(c.lang, 'chat.send'))}</button></form>`;
  const tabs = [{ id: null as string | null, title: t(c.lang, 'chat.main'), agent: null as string | null }, ...v.threads].map((x) =>
    `<li>${x.id === v.current.id ? `<strong aria-current="page">${esc(x.title)}</strong>` : `<a href="${x.id ? `/chat/t/${x.id}` : '/chat'}">${esc(x.title)}</a>`}`
    + (x.id ? ` <span class="tag">${esc(x.agent ? agentName(c, agentKey(x.agent)) : t(c.lang, 'chat.auto'))}</span>` : '') + '</li>').join('');
  const picker = `<option value="">${esc(t(c.lang, 'chat.auto'))}</option>` + v.agents.map((k) => `<option value="${esc(k)}">${esc(agentName(c, agentKey(k)))}</option>`).join('');
  const heading = v.current.id
    ? `<h1>${esc(v.current.title ?? '')}</h1><p class="muted">${esc(v.current.agent ? t(c.lang, 'chat.pinned', { agent: agentName(c, agentKey(v.current.agent)) }) : t(c.lang, 'chat.autoHint'))}</p>`
    : `<h1>${esc(t(c.lang, 'tab.chat'))}</h1><p class="muted">${esc(t(c.lang, 'chat.intro'))}</p>`;
  return page(c, t(c.lang, 'tab.chat'), `${banner(n)}<h2>${esc(t(c.lang, 'chat.conversations'))}</h2><ul class="list">${tabs}</ul>`
    + `<form method="post" action="/chat/new">${field(c, 'chat.newName', '<input name="title" required maxlength="80">')}${field(c, 'chat.newWith', `<select name="agent">${picker}</select>`)}<button>${esc(t(c.lang, 'chat.newButton'))}</button></form>`
    + heading
    + (items.length ? `<ol class="msgs" aria-label="${esc(t(c.lang, 'chat.history'))}">${items.join('')}</ol>` : `<p>${esc(t(c.lang, 'chat.empty'))}</p>`)
    + composer
    + `<h2>${esc(t(c.lang, 'chat.upload'))}</h2><p class="muted">${esc(t(c.lang, 'chat.uploadHint'))}</p>`
    + `<form method="post" action="/chat/upload" enctype="multipart/form-data">${field(c, 'chat.file', '<input type="file" name="file" required>')}<button>${esc(t(c.lang, 'chat.uploadButton'))}</button></form>`, 'chat');
}

// --- Business ---------------------------------------------------------------------------------

export interface NodeView { id: string; label: string; kind: string; status: string; unverified: boolean; evidence: number; links: string[] }
export interface ItemView {
  id: string; type: string; label: string; value: string; trust: string; tier: string | null; restricted: boolean; source: string | null; valid: string | null;
}
export interface WorkflowView {
  id: string; name: string; liveVersion: number | null; practice: boolean; problem: string | null;
  shown: { version: number; planText: string; steps: { kind: string; label: string; approval: boolean }[]; changes: string[] | null } | null;
  versions: { version: number; status: string; by: string }[]; rollbackTo: number | null; draftVersionId: string | null;
}
export interface BusinessView {
  admin: boolean; nodes: NodeView[]; agents: { key: string; paused: boolean }[]; workflows: WorkflowView[];
}

const itemRow = (c: Ctx, i: ItemView) => `<li><strong>${esc(i.label)}</strong>${i.value ? `: ${esc(i.value)}` : ''}<br><span class="tag">${esc(t(c.lang, `trust.${i.trust}`))}</span>`
  + (i.tier ? ` <span class="tag">${esc(t(c.lang, 'lib.tier', { tier: t(c.lang, `tier.${i.tier}`) }))}</span>` : '')
  + (i.restricted ? ` <span class="tag">${esc(t(c.lang, 'lib.restricted'))}</span>` : '')
  + (i.valid ? `<br><span class="muted">${esc(i.valid)}</span>` : '')
  + (i.source ? ` <a href="${esc(i.source)}">${esc(t(c.lang, 'card.source'))}</a>` : '') + '</li>';

function workflowBlock(c: Ctx, w: WorkflowView, admin: boolean): string {
  const s = w.shown;
  const state = w.liveVersion === null ? t(c.lang, 'wf.notLive') : t(c.lang, w.practice ? 'wf.livePractice' : 'wf.live', { version: w.liveVersion });
  return `<section class="card" aria-labelledby="wf-${w.id}"><h3 id="wf-${w.id}">${esc(w.name)}</h3><p>${esc(state)}</p>`
    + (w.problem ? `<p class="banner error">${esc(w.problem)}</p>` : '')
    + (s ? `<details open><summary>${esc(t(c.lang, 'wf.plan', { version: s.version }))}</summary><pre>${esc(s.planText)}</pre>`
      + (s.changes ? `<h3>${esc(t(c.lang, 'wf.changes'))}</h3><ul>${s.changes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '') + '</details>'
      + `<details open><summary>${esc(t(c.lang, 'wf.steps'))}</summary><ol class="steps">${s.steps.map((x) => `<li><strong>${esc(x.kind)}</strong>: ${esc(x.label)}${x.approval ? ` <span class="tag">${esc(t(c.lang, 'wf.needsApproval'))}</span>` : ''}</li>`).join('')}</ol></details>` : '')
    + `<details><summary>${esc(t(c.lang, 'wf.history'))}</summary><ul class="list">${w.versions.map((x) =>
      `<li>${esc(t(c.lang, 'wf.version', { version: x.version }))} · ${esc(t(c.lang, `vstatus.${x.status}`))} · ${esc(x.by)}</li>`).join('')}</ul></details>`
    + (w.draftVersionId ? btn(c, 'wf.askOn', `/business/workflows/${w.id}/activate`, 'primary', `<input type="hidden" name="version" value="${esc(w.draftVersionId)}">`) : '')
    + (admin && w.rollbackTo !== null ? btn(c, 'wf.rollback', `/business/workflows/${w.id}/rollback`, 'danger') + ` <span class="muted">${esc(t(c.lang, 'wf.rollbackTo', { version: w.rollbackTo }))}</span>` : '')
    + '</section>';
}

export function businessPage(c: Ctx, v: BusinessView, n?: Notice): string {
  const names = new Map(v.nodes.map((x) => [x.id, x.label]));
  const diagram = v.nodes.length
    ? `<ul class="list">${v.nodes.map((x) => `<li><strong>${esc(x.label)}</strong> <span class="tag${x.status === 'active' ? ' on' : x.status === 'paused' ? ' paused' : ''}">${esc(t(c.lang, `status.${x.status}`))}</span>`
      + (x.unverified ? ` <span class="tag">${esc(t(c.lang, 'chat.unverified'))}</span>` : '')
      + `<br><span class="muted">${esc(t(c.lang, `nodekind.${x.kind}`))} · ${esc(t(c.lang, x.status === 'active' ? 'node.runs' : 'node.notRun'))}`
      + (x.evidence ? ` · ${esc(t(c.lang, 'node.evidence', { n: x.evidence }))}` : '')
      + (x.links.length ? ` · ${esc(t(c.lang, 'node.links', { names: x.links.map((l) => names.get(l) ?? '?').join(', ') }))}` : '') + '</span></li>').join('')}</ul>`
    : `<p>${esc(t(c.lang, 'diagram.empty'))}</p><form method="post" action="/business/setup">${field(c, 'diagram.prompt', '<textarea name="prompt" required></textarea>')}<button class="primary">${esc(t(c.lang, 'diagram.make'))}</button></form>`;
  const agents = v.agents.map((x) => `<li><strong>${esc(agentName(c, x.key))}</strong> <span class="tag${x.paused ? ' paused' : ' on'}">${esc(t(c.lang, x.paused ? 'agents.paused' : 'agents.running'))}</span> `
    + (v.admin ? btn(c, x.paused ? 'agents.resume' : 'agents.pause', `/business/agents/${x.key}/${x.paused ? 'resume' : 'pause'}`, x.paused ? 'primary' : '') : '') + '</li>').join('');
  return page(c, t(c.lang, 'tab.business'), `<h1>${esc(t(c.lang, 'tab.business'))}</h1>${banner(n)}`
    + `<h2>${esc(t(c.lang, 'diagram.title'))}</h2><p class="muted">${esc(t(c.lang, 'diagram.intro'))}</p>${diagram}`
    + `<h2>${esc(t(c.lang, 'agents.title'))}</h2><p class="muted">${esc(t(c.lang, v.admin ? 'agents.intro' : 'agents.introView'))}</p><ul class="list">${agents}</ul>`
    + `<h2>${esc(t(c.lang, 'wf.title'))}</h2>` + (v.workflows.length ? v.workflows.map((w) => workflowBlock(c, w, v.admin)).join('') : `<p>${esc(t(c.lang, 'wf.empty'))}</p>`)
    + `<h2>${esc(t(c.lang, 'mem.title'))}</h2><p class="muted">${esc(t(c.lang, 'lib.intro'))}</p><p><a href="/business/memory">${esc(t(c.lang, 'mem.open'))}</a></p>`, 'business');
}

// --- Business > Memory -------------------------------------------------------------------------

export interface MemoryView {
  admin: boolean; filter: { q: string; type: string; trust: string; tier: string };
  conflicts: { id: string; items: ItemView[] }[]; items: ItemView[];
}
const REASONS = ['wrong_value', 'wrong_source', 'outdated', 'wrong_entity', 'other'];
const TIERS = ['money', 'commitments', 'identity', 'general'];

export function memoryPage(c: Ctx, v: MemoryView, n?: Notice): string {
  const opt = (value: string, key: string, cur: string) => `<option value="${value}"${value === cur ? ' selected' : ''}>${esc(t(c.lang, key))}</option>`;
  const f = v.filter;
  const search = `<form method="get" action="/business/memory">${field(c, 'mem.search', `<input type="search" name="q" value="${esc(f.q)}" maxlength="200">`)}`
    + field(c, 'mem.type', `<select name="type">${opt('', 'mem.any', f.type)}${opt('document', 'lib.documents', f.type)}${opt('fact', 'lib.facts', f.type)}${opt('observation', 'mem.observations', f.type)}</select>`)
    + field(c, 'mem.trust', `<select name="trust">${opt('', 'mem.any', f.trust)}${['verified', 'employee_provided', 'agent_observed'].map((x) => opt(x, `trust.${x}`, f.trust)).join('')}</select>`)
    + field(c, 'mem.risk', `<select name="tier">${opt('', 'mem.any', f.tier)}${TIERS.map((x) => opt(x, `tier.${x}`, f.tier)).join('')}</select>`)
    + `<button class="primary">${esc(t(c.lang, 'mem.searchButton'))}</button></form>`;
  const row = (i: ItemView) => {
    const fix = i.type !== 'document'
      ? `<details><summary>${esc(t(c.lang, 'mem.fix'))}</summary><form method="post" action="/business/memory/${i.id}/correct">`
        + field(c, 'mem.newValue', '<input name="value" required maxlength="500">')
        + field(c, 'mem.reason', `<select name="reason">${REASONS.map((x) => `<option value="${x}">${esc(t(c.lang, `mem.reason.${x}`))}</option>`).join('')}</select>`)
        + field(c, 'mem.note', '<input name="note" maxlength="500">') + `<button>${esc(t(c.lang, 'mem.fixSend'))}</button></form></details>`
      : v.admin && i.trust !== 'verified' ? btn(c, 'mem.verify', `/business/memory/${i.id}/verify`, 'primary') : '';
    return itemRow(c, i).replace(/<\/li>$/, `${fix}</li>`);
  };
  const section = (title: string, items: string[], empty: string) => `<h3>${esc(title)}</h3>` + (items.length ? `<ul class="list">${items.join('')}</ul>` : `<p class="muted">${esc(t(c.lang, empty))}</p>`);
  const of = (type: string) => v.items.filter((i) => i.type === type).map(row);
  return page(c, t(c.lang, 'mem.title'), `<p><a href="/business">${esc(t(c.lang, 'tab.business'))}</a></p><h1>${esc(t(c.lang, 'mem.title'))}</h1>${banner(n)}`
    + `<p class="muted">${esc(t(c.lang, 'lib.intro'))} ${esc(t(c.lang, 'mem.fixHint'))}</p>${search}`
    + section(t(c.lang, 'lib.conflicts'), v.conflicts.map((x) => `<li><strong>${esc(t(c.lang, 'lib.conflictHint'))}</strong><ul class="list">${x.items.map((i) => itemRow(c, i)).join('')}</ul></li>`), 'lib.noConflicts')
    + section(t(c.lang, 'lib.documents'), of('document'), 'mem.none') + section(t(c.lang, 'lib.facts'), of('fact'), 'mem.none') + section(t(c.lang, 'mem.observations'), of('observation'), 'mem.none'), 'business');
}

// --- Settings ---------------------------------------------------------------------------------

export interface SettingsView {
  admin: boolean; mfaEnabled: boolean; mfaSecret?: string; warning: string | null;
  members: { id: string; name: string; email: string; role: string; status: string; me: boolean }[];
  memoryAccess: string; margin: number | null; priceMove: number | null; languages: string[];
  connections: { id: string; provider: string; scopes: string[]; status: string }[]; flags: { flag: string; enabled: boolean }[]; at: Date | string;
  onboarding: { step: string; done: boolean }[];
}
const percent = (x: number | null) => x === null ? '' : String(Number((x * 100).toFixed(4)));

export function settingsPage(c: Ctx, v: SettingsView, n?: Notice): string {
  const sel = (name: string, value: string, opts: string[], key: (o: string) => string) =>
    `<select name="${name}">${opts.map((o) => `<option value="${o}"${o === value ? ' selected' : ''}>${esc(t(c.lang, key(o)))}</option>`).join('')}</select>`;
  const form = (action: string, body: string, key: string) => v.admin ? `<form method="post" action="${action}">${body}<button class="primary">${esc(t(c.lang, key))}</button></form>` : '';
  const members = v.members.map((m) => `<li><strong>${esc(m.name)}</strong> (${esc(m.email)}) · ${esc(t(c.lang, `role.${m.role}`))} · ${esc(t(c.lang, `pstatus.${m.status}`))}${m.me ? ` · ${esc(t(c.lang, 'members.you'))}` : ''}`
    + (v.admin ? `<form method="post" action="/settings/members/${m.id}/role" class="actions">${field(c, 'members.role', sel('role', m.role, ['employee', 'admin'], (o) => `role.${o}`))}<button>${esc(t(c.lang, 'members.changeRole'))}</button></form>`
      + btn(c, m.status === 'active' ? 'members.suspend' : 'members.reinstate', `/settings/members/${m.id}/${m.status === 'active' ? 'suspend' : 'reinstate'}`, m.status === 'active' ? 'danger' : '') : '') + '</li>').join('');
  const mfa = v.mfaEnabled ? `<p>${esc(t(c.lang, 'mfa.on'))}</p>`
    : v.mfaSecret
      ? `<p>${esc(t(c.lang, 'mfa.key'))}</p><p><strong>${esc(v.mfaSecret)}</strong></p><form method="post" action="/settings/mfa/confirm">${field(c, 'mfa.code', '<input name="code" inputmode="numeric" autocomplete="one-time-code" required>')}<button class="primary">${esc(t(c.lang, 'mfa.confirm'))}</button></form>`
      : `<p>${esc(t(c.lang, 'mfa.off'))}</p>${btn(c, 'mfa.start', '/settings/mfa/start', 'primary')}`;
  const unset = t(c.lang, 'margin.unset');
  const onboarding = v.admin && v.onboarding.some((o) => !o.done)
    ? `<h2>${esc(t(c.lang, 'onb.title'))}</h2><ol class="list">${v.onboarding.map((o) => `<li>${esc(t(c.lang, `onb.${o.step}`))} · ${esc(t(c.lang, o.done ? 'onb.done' : 'onb.todo'))}</li>`).join('')}</ol>` : '';
  return page(c, t(c.lang, 'tab.settings'), `<h1>${esc(t(c.lang, 'tab.settings'))}</h1>${banner(n)}${v.admin ? '' : `<p class="muted">${esc(t(c.lang, 'settings.adminOnly'))}</p>`}${onboarding}`
    + (v.admin ? `<h2>${esc(t(c.lang, 'mfa.title'))}</h2>${mfa}` : '')
    + `<h2>${esc(t(c.lang, 'members.title'))}</h2>${v.warning ? `<p class="banner" role="status">${esc(t(c.lang, 'members.warning'))}</p>` : ''}<ul class="list">${members}</ul>`
    + form('/settings/invite', `<h3>${esc(t(c.lang, 'members.invite'))}</h3>${field(c, 'login.email', '<input name="email" type="email" required>')}${field(c, 'members.role', sel('role', 'employee', ['employee', 'admin'], (o) => `role.${o}`))}`, 'members.sendInvite')
    + `<h2>${esc(t(c.lang, 'rules.title'))}</h2><p>${esc(t(c.lang, 'rules.auto'))}</p><p>${esc(t(c.lang, 'rules.mode'))}</p>`
    + (v.admin ? form('/settings/approval', field(c, 'rules.memory', sel('access', v.memoryAccess, ['any_employee', 'admin_only'], (o) => `access.${o}`)), 'settings.save')
      : `<p>${esc(t(c.lang, 'rules.memory'))}: ${esc(t(c.lang, `access.${v.memoryAccess}`))}</p>`)
    + `<h2>${esc(t(c.lang, 'margin.title'))}</h2><p class="muted">${esc(t(c.lang, 'margin.intro'))}</p>`
    + (v.admin ? form('/settings/thresholds', field(c, 'margin.margin', `<input name="margin" type="number" step="any" min="0" value="${esc(percent(v.margin))}">`) + field(c, 'margin.move', `<input name="move" type="number" step="any" min="0" value="${esc(percent(v.priceMove))}">`), 'settings.save')
      : `<p>${esc(t(c.lang, 'margin.margin'))}: ${esc(v.margin === null ? unset : `${percent(v.margin)}%`)}</p><p>${esc(t(c.lang, 'margin.move'))}: ${esc(v.priceMove === null ? unset : `${percent(v.priceMove)}%`)}</p>`)
    + `<h2>${esc(t(c.lang, 'conn.title'))}</h2><p class="muted">${esc(t(c.lang, 'conn.intro'))}</p>`
    + `<ul class="list">${v.connections.length ? v.connections.map((x) => `<li>${esc(x.provider)} · ${esc(t(c.lang, `cstatus.${x.status}`))} · ${esc(x.scopes.join(', '))}${v.admin && x.status === 'connected' ? btn(c, 'conn.revoke', `/settings/connections/${x.id}/revoke`, 'danger') : ''}</li>`).join('') : `<li>${esc(t(c.lang, 'conn.none'))}</li>`}</ul>`
    + `<ul class="list">${v.flags.map((x) => `<li>${esc(t(c.lang, `flag.${x.flag}`))} · ${esc(t(c.lang, x.enabled ? 'flag.on' : 'flag.off'))}</li>`).join('')}</ul>`
    + `<h2>${esc(t(c.lang, 'lang.title'))}</h2><p class="muted">${esc(t(c.lang, 'lang.intro'))}</p>`
    + (v.admin ? form('/settings/languages', ['en', 'ms', 'zh'].map((l) => `<p><label><input type="checkbox" name="lang" value="${l}"${v.languages.includes(l) ? ' checked' : ''}>${esc(t(c.lang, `lang.${l}`))}</label></p>`).join(''), 'settings.save')
      : `<p>${esc(v.languages.map((l) => t(c.lang, `lang.${l}`)).join(', '))}</p>`)
    + `<h2>${esc(t(c.lang, 'early.title'))}</h2><p>${esc(t(c.lang, 'early.body'))}</p><p class="muted">${esc(when(c, v.at))}</p>`, 'settings');
}

export const inviteDonePage = (c: Ctx, email: string, token: string) => page(c, t(c.lang, 'tab.settings'),
  `<h1>${esc(t(c.lang, 'members.invited'))}</h1><p>${esc(t(c.lang, 'members.inviteCode', { email }))}</p><p><strong>${esc(token)}</strong></p><p class="muted">${esc(t(c.lang, 'members.inviteHint'))}</p><p><a href="/settings">${esc(t(c.lang, 'settings.back'))}</a></p>`, 'settings');
