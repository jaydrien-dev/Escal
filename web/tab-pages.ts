import { ALWAYS, SWITCHABLE } from '../memory/privacy.ts';
import { icon } from './icons.ts';
import { COMPOSER_SCRIPT } from './composer.ts';
import type { FormRequest } from '../chat/forms.ts';
import { formCards } from './formcard.ts';
import { jobCards, type RunStrip } from './jobcards.ts';
import { PUSH_SCRIPT } from './live.ts';
import { operationsBody, type OpsView } from './operations.ts';
import { t } from './i18n.ts';
import { esc, page, when, type Ctx } from './pages.ts';
import { richText } from './rich.ts';

// Chat, Business and Settings (Session 12). Same rules as pages.ts: plain words, no code, escaped text, forms only.
export type Notice = { ok: string } | { error: string };
export const banner = (n?: Notice) => !n ? '' : 'error' in n ? `<p class="banner error" role="alert">${esc(n.error)}</p>` : `<p class="banner" role="status">${esc(n.ok)}</p>`;
const agentName = (c: Ctx, k: string) => t(c.lang, `agent.${k === 'strategy' ? 'admin' : k}`); // rows from before Strategy joined Admin say strategy
export const btn = (c: Ctx, key: string, action: string, cls = '', extra = '') => `<form method="post" action="${action}" class="inline">${extra}<button${cls ? ` class="${cls}"` : ''}>${esc(t(c.lang, key))}</button></form>`;
const field = (c: Ctx, key: string, input: string) => `<p><label>${esc(t(c.lang, key))}${input}</label></p>`;

// --- Chat -------------------------------------------------------------------------------------

export interface ChatView {
  mode: 'home' | 'all' | 'session' | 'client'; hasMore: boolean; voice: boolean; prefill?: string; forms?: FormRequest[]; jobs?: RunStrip[];
  sessions: { id: string; title: string; last: Date | string; agents: string[]; client?: { id: string; stage: string; by?: string | null; mine?: boolean } }[];
  messages: { role: 'user' | 'agent'; content: string; label: string | null; agent: string | null; by?: string | null; waiting?: string | null; editText?: string | null; bulk?: boolean }[];
  current: { id: string | null; title: string | null; context?: { percent: number; used: number; limit: number }; client?: { by: string | null; email: string | null; stage: string; stages: string[]; undo?: string | null; people: { id: string; name: string }[]; jobs: { id: string; title: string; status: 'open' | 'done' }[]; requests: { id: string; reference: string; title: string; stage: string; status: string }[]; notes: { id: string; text: string }[]; access: { id: string; name: string }[]; payments: { id: string; amount: string | number | null; currency: string | null; note: string | null; status: string }[]; repeat?: { every: number; monthDay?: number | null; next: string } | null; admin: boolean } };
}
const agentKey = (k: string) => k;
const AGENT_KEYS = ['builder', 'sales', 'admin', 'secretary', 'marketing', 'research'];

// One dot per agent, coloured by a placeholder token (the colours are not approved yet). The name is always available as text.
const dot = (c: Ctx, k: string) => `<span class="adot a-${k}" role="img" aria-label="${esc(agentName(c, k))}" title="${esc(agentName(c, k))}"></span>`;
const stageTag = (x: ChatView['sessions'][number]) => x.client ? ` <span class="stage">${esc(x.client.stage)}</span>` : '';
const byTag = (c: Ctx, x: ChatView['sessions'][number]) => x.client && x.client.mine === false ? ` <span class="muted">${esc(x.client.by ? t(c.lang, 'chat.byName', { name: x.client.by }) : t(c.lang, 'chat.byMail'))}</span>` : '';
const sessionRow = (c: Ctx, x: ChatView['sessions'][number]) =>
  `<li><a href="/chat/t/${x.id}">${esc(x.title)}</a>${stageTag(x)}${byTag(c, x)} <span class="adots">${x.agents.map((k) => dot(c, k)).join('')}</span><br><span class="muted">${esc(t(c.lang, 'chat.lastActive', { when: when(c, x.last) }))}</span></li>`;

// Clients first, with their stage, then the other chats, each under its own heading so the two never mix.
const groups = (c: Ctx, list: ChatView['sessions'], row: (x: ChatView['sessions'][number]) => string, cls = 'list') => {
  const cl = list.filter((x) => x.client && x.client.mine !== false), others = list.filter((x) => x.client && x.client.mine === false), other = list.filter((x) => !x.client);
  const block = (key: string, xs: typeof list) => `<h2>${esc(t(c.lang, key))}</h2>` + (xs.length ? `<ul class="${cls}">${xs.map(row).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, key === 'chat.clients' ? 'chat.noClients' : 'chat.noSessions'))}</p>`);
  // Clients someone else brought in sit in their own part, with who brought each one. Opening one and saying what you need makes it yours as well.
  const pool = others.length ? `<h2>${esc(t(c.lang, 'chat.otherClients'))}</h2><p class="muted">${esc(t(c.lang, 'chat.otherClientsHint'))}</p><ul class="${cls}">${others.map(row).join('')}</ul>` : '';
  return block('chat.clients', cl) + pool + block('chat.otherChats', other);
};

export function chatPage(c: Ctx, v: ChatView, n?: Notice): string {
  const title = t(c.lang, 'tab.chat');
  if (v.mode === 'home') {
    return page(c, title, `<div class="chat-home">${banner(n)}<h1>${esc(t(c.lang, 'chat.homeTitle'))}</h1><p class="muted">${esc(t(c.lang, 'chat.homeHint'))}</p>`
      + `<form method="post" action="/chat/start"><p><label>${esc(t(c.lang, 'chat.message'))}<textarea name="text" required maxlength="4000" rows="4">${esc(v.prefill ?? '')}</textarea></label></p><button class="primary">${esc(t(c.lang, 'chat.start'))}</button></form>`
      + `<div data-live-zone="side" data-live-topics="chat">${groups(c, v.sessions, (x) => sessionRow(c, x))}</div>`
      + (v.hasMore ? `<p><a class="btn" href="/chat/all">${esc(t(c.lang, 'chat.viewAll'))}</a></p>` : '') + `<script>${PUSH_SCRIPT}</script></div>`, 'chat');
  }
  if (v.mode === 'all') {
    return page(c, title, `${banner(n)}<p><a href="/chat">${esc(t(c.lang, 'chat.back'))}</a></p><h1>${esc(t(c.lang, 'chat.allTitle'))}</h1>`
      + `<p class="muted">${esc(t(c.lang, 'chat.legend'))} ${AGENT_KEYS.map((k) => `${dot(c, k)} ${esc(agentName(c, k))}`).join(' · ')}</p>`
      + groups(c, v.sessions, (x) => sessionRow(c, x), 'list scroll'), 'chat');
  }
  const base = `/chat/t/${v.current.id}`;
  // Everything about the client lives on its own page, reached from the chat, so the chat stays a plain chat window.
  if (v.mode === 'client') {
    const k = v.current.client;
    return page(c, v.current.title ?? title, `${banner(n)}<p><a href="${base}">${esc(t(c.lang, 'client.backToChat'))}</a></p><h1>${esc(v.current.title ?? '')}${k ? ` <span class="stage">${esc(k.stage)}</span>` : ''}</h1>${clientBar(c, v, base)}`, 'chat');
  }
  // The session: a list of chats on the left, the conversation in the middle, the box at the bottom. Agents show as small coloured icons.
  const avatar = (k: string | null) => `<span class="avatar ${k ? `a-${k}` : 'a-helper'}" role="img" aria-label="${esc(k ? agentName(c, k) : t(c.lang, 'chat.helper'))}" title="${esc(k ? agentName(c, k) : t(c.lang, 'chat.helper'))}">${icon(k ?? 'helper')}</span>`;
  const bubble = (m: ChatView['messages'][number]) => {
    const k = m.agent ? agentKey(m.agent) : null;
    // What another person on the team wrote in this chat is shown the way a group chat shows it: on the left, with their name. No notice is made of it.
    if (m.role === 'user' && m.by) return `<li class="b agent person"><span class="avatar a-helper" role="img" aria-label="${esc(m.by)}" title="${esc(m.by)}">${esc(Array.from(m.by)[0]?.toUpperCase() ?? '?')}</span><div class="bubble"><p class="msg-meta">${esc(m.by)}</p><p class="msg-text">${esc(m.content)}</p></div></li>`;
    return m.role === 'user'
      ? `<li class="b user"><div class="bubble"><p class="msg-text">${esc(m.content)}</p></div>${k ? `<p class="sent">${esc(t(c.lang, 'chat.handledBy', { agent: agentName(c, k) }))}</p>` : ''}</li>`
      : `<li class="b agent">${avatar(k)}<div class="bubble"><p class="msg-meta">${esc(t(c.lang, 'inbox.from', { agent: k ? agentName(c, k) : t(c.lang, 'chat.helper') }))}${m.label === 'unverified' ? ` · <strong>${esc(t(c.lang, 'chat.unverified'))}</strong>` : ''}</p>${richText(m.content, `${base}/send`, t(c.lang, 'chat.send'))}${m.waiting ? `<div class="actions">${btn(c, m.bulk ? 'client.doAll' : 'client.doIt', `${base}/${m.bulk ? 'doall' : 'do'}`, 'primary', `<input type="hidden" name="approval" value="${esc(m.waiting)}">`)}${m.bulk ? '' : btn(c, 'client.notThis', `${base}/no`, '', `<input type="hidden" name="approval" value="${esc(m.waiting)}">`)}</div>${m.editText ? `<details class="fold"><summary>${esc(t(c.lang, 'client.editFirst'))}</summary><form method="post" action="${base}/do"><input type="hidden" name="approval" value="${esc(m.waiting)}"><p><textarea name="edited" rows="8" maxlength="4000" required>${esc(m.editText)}</textarea></p><p><label>${esc(t(c.lang, 'client.editReason'))}<input name="reason" maxlength="300"></label></p><button class="primary">${esc(t(c.lang, 'client.editSave'))}</button></form></details>` : ''}` : ''}</div></li>`;
  };
  const side = `<aside class="chat-side" data-live-zone="side" data-live-topics="chat" aria-label="${esc(t(c.lang, 'chat.allTitle'))}"><a class="btn" href="/chat">${esc(t(c.lang, 'chat.newChat'))}</a>`
    + `<ul class="side-list">${v.sessions.filter((x, i) => i < 40 || x.id === v.current.id).map((x) => `<li>${x.id === v.current.id ? `<a href="/chat/t/${x.id}" aria-current="page">` : `<a href="/chat/t/${x.id}">`}<span class="side-title">${esc(x.title)}</span>${x.client ? `<span class="stage">${esc(x.client.stage)}</span>` : ''}`
      + `<span class="adots">${x.agents.map((k) => dot(c, k)).join('')}</span></a></li>`).join('')}</ul></aside>`;
  const stage = v.current.client?.stage ?? '';
  const next = ['Quoted', 'Waiting'].includes(stage) ? 'confirmation' : ['Confirmed', 'Prepared', 'Delivered'].includes(stage) ? 'reminder' : null;
  const suggest = next ? `<div class="actions suggest">${btn(c, next === 'confirmation' ? 'client.suggestConfirm' : 'client.suggestRemind', `${base}/prepare`, '', `<input type="hidden" name="kind" value="${next}">`)}</div>` : '';
  const composer = `<form class="composer" method="post" action="${base}/send" enctype="multipart/form-data" data-typing="${esc(t(c.lang, 'chat.typing'))}" data-offline="${esc(t(c.lang, 'chat.offline'))}" data-rec="${esc(t(c.lang, 'chat.voiceRec'))}" data-busy="${esc(t(c.lang, 'chat.voiceBusy'))}" data-fail="${esc(t(c.lang, 'chat.voiceFail'))}" data-denied="${esc(t(c.lang, 'chat.voiceDenied'))}">`
    + `<label class="sr" for="msg">${esc(t(c.lang, 'chat.message'))}</label><textarea id="msg" name="text" rows="2" maxlength="4000" placeholder="${esc(t(c.lang, 'chat.placeholder'))}">${esc(v.prefill ?? '')}</textarea>`
    + `<div class="composer-bar"><label class="iconbtn attach" title="${esc(t(c.lang, 'chat.attach'))}">${icon('attach')}<span class="sr">${esc(t(c.lang, 'chat.attach'))}</span><input type="file" name="file" class="sr"></label><span class="filename" aria-live="polite"></span>`
    + (v.voice
      ? `<button type="button" class="iconbtn mic" aria-pressed="false" title="${esc(t(c.lang, 'chat.mic'))}" aria-label="${esc(t(c.lang, 'chat.mic'))}">${icon('mic')}</button>`
      : `<button type="button" class="iconbtn mic" disabled aria-disabled="true" title="${esc(t(c.lang, 'chat.micSoon'))}" aria-label="${esc(t(c.lang, 'chat.micSoon'))}">${icon('mic')}</button>`)
    + `<button class="primary send" aria-label="${esc(t(c.lang, 'chat.send'))}">${icon('send')}<span class="send-text">${esc(t(c.lang, 'chat.send'))}</span></button></div>`
    + `<p id="voice-status" class="muted voice-status" role="status" aria-live="polite"></p></form><script>${COMPOSER_SCRIPT}</script><script>${PUSH_SCRIPT}</script>`;
  return page(c, title, `<div class="chat-shell">${side}<section class="chat-main"><header class="chat-head"><a class="chat-back" href="/chat/all">${esc(t(c.lang, 'chat.chats'))}</a><h1>${esc(v.current.title ?? '')}${v.current.client ? ` <span class="stage">${esc(v.current.client.stage)}</span>` : ''}</h1>${v.current.client ? `<a class="btn" href="${base}/client">${esc(t(c.lang, 'client.details'))}</a>` : ''}</header>${v.current.context ? `<form method="post" action="${base}/send" class="inline ctx" data-live-zone="ctx" data-live-topics="chat"><span class="muted" role="status">${esc(t(c.lang, 'ctx.used', { pct: String(v.current.context.percent), used: String(v.current.context.used), limit: String(v.current.context.limit) }))}</span> <input type="hidden" name="text" value="/compact"><button>${esc(t(c.lang, 'ctx.compact'))}</button></form>` : ''}`
    + `<div class="chat-scroll" tabindex="0" aria-label="${esc(t(c.lang, 'chat.history'))}"><div class="chat-inner" data-live-zone="chat">${banner(n)}${jobCards(c, v.current.id ?? '', v.jobs ?? [])}`
    + (v.messages.length ? `<ol class="bubbles">${v.messages.map(bubble).join('')}</ol>` : `<p class="muted">${esc(t(c.lang, 'chat.empty'))}</p>`) + `${suggest}</div></div><div class="formzone" data-live-zone="forms" data-live-topics="chat">${formCards(c, v.forms ?? [])}</div>${composer}</section></div>`, 'chat');
}

// For a client's chat: the stage, one tap to move it, small jobs, notes only this session reads, and for an
// admin who else may see this client.
function clientBar(c: Ctx, v: ChatView, base: string): string {
  const k = v.current.client;
  if (!k) return '';
  const jobs = `<details class="fold"><summary>${esc(t(c.lang, 'client.jobs'))} (${k.jobs.filter((j) => j.status === 'open').length})</summary><ul class="list">${k.jobs.map((j) =>
    `<li>${j.status === 'done' ? `<s>${esc(j.title)}</s>` : `${esc(j.title)} ${btn(c, 'client.jobDone', `${base}/job/${j.id}/done`)}`}</li>`).join('')}</ul>`
    + `<form method="post" action="${base}/job" class="inline"><label>${esc(t(c.lang, 'client.addJob'))} <input name="title" maxlength="120" required></label> <button>${esc(t(c.lang, 'client.add'))}</button></form></details>`;
  const requests = `<details class="fold"><summary>${esc(t(c.lang, 'job.requests'))} (${k.requests.length})</summary>${k.requests.length ? `<ul class="list">${k.requests.map((j) => `<li><a href="/jobs/${j.id}">${esc(j.reference)}${j.title ? ` ${esc(j.title)}` : ''}</a> · ${esc(j.stage)} · ${esc(t(c.lang, `job.status.${j.status}`))}</li>`).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, 'job.none'))}</p>`}</details>`;
  const notes = `<details class="fold"><summary>${esc(t(c.lang, 'client.notes'))} (${k.notes.length})</summary><p class="muted">${esc(t(c.lang, 'client.notesHint'))}</p><ul class="list">${k.notes.map((n) => `<li>${esc(n.text)} ${btn(c, 'client.shareNote', `${base}/promote`, '', `<input type="hidden" name="note" value="${esc(n.id)}">`)}</li>`).join('')}</ul>`
    + `<form method="post" action="${base}/note" class="inline"><label>${esc(t(c.lang, 'client.addNote'))} <input name="text" maxlength="1000" required></label> <button>${esc(t(c.lang, 'client.add'))}</button></form></details>`;
  const pay = `<details class="fold"><summary>${esc(t(c.lang, 'pay.title'))} (${k.payments.length})</summary><p class="muted">${esc(t(c.lang, 'pay.hint'))}</p><ul class="list">${k.payments.map((p) =>
    `<li>${esc(t(c.lang, `pay.status.${p.status}`))}${p.amount !== null ? ` · ${esc(String(p.amount))}${p.currency ? ` ${esc(p.currency)}` : ''}` : ''}${p.note ? ` · ${esc(p.note)}` : ''}`
    + (k.admin && p.status === 'awaiting_check' ? ` <form method="post" action="${base}/paycheck" class="inline"><input type="hidden" name="payment" value="${esc(p.id)}"><button name="ok" value="1" class="primary">${esc(t(c.lang, 'pay.confirm'))}</button> <button name="ok" value="0">${esc(t(c.lang, 'pay.notConfirm'))}</button></form>` : '') + '</li>').join('')}</ul>`
    + `<form method="post" action="${base}/pay"><p><label>${esc(t(c.lang, 'pay.amount'))} <input name="amount" type="number" step="any" min="0"></label> <label>${esc(t(c.lang, 'pay.currency'))} <input name="currency" maxlength="3" size="4"></label></p>`
    + `<p><label>${esc(t(c.lang, 'pay.note'))} <input name="note" maxlength="300"></label></p><button name="received" value="1" class="primary">${esc(t(c.lang, 'pay.received'))}</button> <button name="received" value="0">${esc(t(c.lang, 'pay.notYet'))}</button></form></details>`;
  const repeat = `<details class="fold"${k.repeat ? ' open' : ''}><summary>${esc(t(c.lang, 'repeat.title'))}</summary><p class="muted">${esc(t(c.lang, 'repeat.hint'))}</p>`
    + (k.repeat ? `<p>${esc(t(c.lang, k.repeat.monthDay ? 'repeat.onMonth' : 'repeat.on', { n: k.repeat.monthDay ?? k.repeat.every, d: k.repeat.next }))}</p><form method="post" action="${base}/repeat" class="inline"><button name="every" value="stop">${esc(t(c.lang, 'repeat.stop'))}</button></form>` : '')
    + `<form method="post" action="${base}/repeat" class="snoozechips">${['week', 'fortnight', 'month'].map((w) => `<button name="every" value="${w}" class="chipbtn">${esc(t(c.lang, `repeat.${w}`))}</button>`).join(' ')}</form></details>`;
  const email = `<form method="post" action="${base}/email" class="inline"><label>${esc(t(c.lang, 'client.email'))} <input name="email" type="email" value="${esc(k.email ?? '')}" required></label> <button>${esc(t(c.lang, 'client.add'))}</button></form>${k.email ? '' : `<p class="muted">${esc(t(c.lang, 'client.noEmail'))}</p>`}`;
  return `<div class="client-bar"><form method="post" action="${base}/stage" class="inline"><label>${esc(t(c.lang, 'client.stage'))} <select name="stage">${k.stages.map((s) => `<option${s === k.stage ? ' selected' : ''}>${esc(s)}</option>`).join('')}</select></label> <button>${esc(t(c.lang, 'client.move'))}</button></form>${k.undo ? `<form method="post" action="${base}/undo" class="inline"><button>${esc(t(c.lang, 'client.undo', { stage: k.undo }))}</button></form>` : ''}`
    + `<p class="muted">${esc(k.by ? t(c.lang, 'client.broughtBy', { name: k.by }) : t(c.lang, 'client.byEmail'))}</p><p class="muted">${esc(t(c.lang, 'client.stageNote'))}</p>` + email + requests + repeat + jobs + notes + pay
    + (k.access.length ? `<form method="post" action="${base}/unshare" class="inline"><label>${esc(t(c.lang, 'client.removeAccess'))} <select name="person">${k.access.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label> <button class="danger">${esc(t(c.lang, 'client.remove'))}</button></form>` : '')
    + (k.people.length ? `<form method="post" action="${base}/share" class="inline"><label>${esc(t(c.lang, 'client.shareWith'))} <select name="person">${k.people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label> <button>${esc(t(c.lang, 'client.share'))}</button></form>` : '') + '</div>';
}

// --- Business ---------------------------------------------------------------------------------

// One request (Session 13H): the stage, what it points at with each source, what is waiting, time in each stage, and the draft button.
export interface JobView { id: string; reference: string; title: string; stage: string; status: string; opened: string; client: string; thread: string | null; links: { kind: string; source: string; href: string | null }[]; waiting: string[]; times: { stage: string; ms: number }[]; total: number | null }
const dur = (c: Ctx, ms: number) => ms < 3_600_000 ? t(c.lang, 'job.lessHour') : ms < 172_800_000 ? t(c.lang, 'job.hours', { n: Math.round(ms / 3_600_000) }) : t(c.lang, 'job.days', { n: Math.round(ms / 8_640_000) / 10 });
export function jobPage(c: Ctx, v: JobView, n?: Notice): string {
  const back = v.thread ? `<p><a href="/chat/t/${v.thread}/client">${esc(t(c.lang, 'job.back'))}: ${esc(v.client)}</a></p>` : '';
  return page(c, v.reference, `<h1>${esc(v.reference)}${v.title ? ` ${esc(v.title)}` : ''}</h1>${back}${banner(n)}<p>${esc(t(c.lang, 'job.stage'))}: <span class="stage">${esc(v.stage)}</span> · ${esc(t(c.lang, `job.status.${v.status}`))} · ${esc(t(c.lang, 'job.opened'))} ${esc(v.opened)}</p>`
    + `<h2>${esc(t(c.lang, 'job.links'))}</h2>${v.links.length ? `<ul class="list">${v.links.map((l) => `<li>${esc(t(c.lang, `job.kind.${l.kind}`))} · ${l.href ? `<a href="${esc(l.href)}">${esc(t(c.lang, 'job.source'))}</a>` : esc(l.source)}</li>`).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, 'job.noLinks'))}</p>`}`
    + `<h2>${esc(t(c.lang, 'job.waiting'))}</h2>${v.waiting.length ? `<ul class="list">${v.waiting.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, 'job.nothingWaiting'))}</p>`}`
    + `<h2>${esc(t(c.lang, 'job.time'))}</h2><ul class="list">${v.times.map((x) => `<li>${esc(x.stage)}: ${esc(dur(c, x.ms))}</li>`).join('')}</ul><p>${v.total === null ? esc(t(c.lang, 'job.notClosed')) : `${esc(t(c.lang, 'job.total'))}: ${esc(dur(c, v.total))}`}</p>`
    + (v.status === 'open' ? `<form method="post" action="/jobs/${v.id}/update"><p class="muted">${esc(t(c.lang, 'job.draftNote'))}</p><button class="primary">${esc(t(c.lang, 'job.draft'))}</button></form>` : ''), 'chat');
}

export interface NodeView { id: string; label: string; kind: string; status: string; unverified: boolean; evidence: number; links: string[] }
export interface ItemView {
  id: string; type: string; label: string; value: string; trust: string; tier: string | null; restricted: boolean; source: string | null; valid: string | null;
  state: 'live' | 'expired' | 'archived';
}
export interface WorkflowView {
  id: string; name: string; liveVersion: number | null; practice: boolean; problem: string | null;
  shown: { version: number; planText: string; steps: { kind: string; label: string; approval: boolean; notes: string[] }[]; changes: string[] | null } | null;
  versions: { version: number; status: string; by: string }[]; rollbackTo: number | null; draftVersionId: string | null;
  trust?: { accurate: number; decided: number; rate: number | null; needDecided: number; needRate: number; mode: string; eligible: boolean; asked: boolean } | null;
}
export interface TeamLine { agent: string; goal: string; status: string; turns: number; calls: number; child: boolean }
export interface BusinessView {
  admin: boolean; nodes: NodeView[]; agents: { key: string; paused: boolean }[]; workflows: WorkflowView[]; team: TeamLine[]; loops?: { id: string; title: string; agent: string; goal: string; reads: string[]; usesModel: boolean; on: boolean; stopped: boolean; dismissed: number; last: { status: string; at: Date | string } | null }[];
}

const itemRow = (c: Ctx, i: ItemView) => `<li><strong>${esc(i.label)}</strong>${i.value ? `: ${esc(i.value)}` : ''}<br><span class="tag">${esc(t(c.lang, `trust.${i.trust}`))}</span>`
  + (i.tier ? ` <span class="tag">${esc(t(c.lang, 'lib.tier', { tier: t(c.lang, `tier.${i.tier}`) }))}</span>` : '')
  + (i.restricted ? ` <span class="tag">${esc(t(c.lang, 'lib.restricted'))}</span>` : '')
  + (i.state !== 'live' ? ` <span class="tag">${esc(t(c.lang, `mem.state.${i.state}`))}</span>` : '')
  + (i.valid ? `<br><span class="muted">${esc(i.valid)}</span>` : '')
  + (i.source ? ` <a href="${esc(i.source)}">${esc(t(c.lang, 'card.source'))}</a>` : '') + '</li>';

function workflowBlock(c: Ctx, w: WorkflowView, admin: boolean): string {
  const s = w.shown;
  const state = w.liveVersion === null ? t(c.lang, 'wf.notLive') : t(c.lang, w.practice ? 'wf.livePractice' : 'wf.live', { version: w.liveVersion });
  const tr = w.trust;
  const trust = !tr || w.liveVersion === null ? '' : tr.mode === 'exception_only'
    ? `<p>${esc(t(c.lang, 'trust.auto'))}</p>${admin ? btn(c, 'trust.back', `/business/workflows/${w.id}/ask`) : ''}`
    : `<p class="muted">${esc(t(c.lang, 'trust.progress', { ok: tr.accurate, done: tr.decided, need: tr.needDecided, pct: Math.round(tr.needRate * 100) }))}</p>`
      + (tr.asked ? `<p class="muted">${esc(t(c.lang, 'trust.waiting'))}</p>` : tr.eligible && admin ? btn(c, 'trust.make', `/business/workflows/${w.id}/automatic`, 'primary') : '');
  return `<section class="card" aria-labelledby="wf-${w.id}"><h3 id="wf-${w.id}">${esc(w.name)}</h3><p>${esc(state)}</p>${trust}`
    + (w.problem ? `<p class="banner error">${esc(w.problem)}</p>` : '')
    + (s ? `<details open><summary>${esc(t(c.lang, 'wf.plan', { version: s.version }))}</summary><pre>${esc(s.planText)}</pre>`
      + (s.changes ? `<h3>${esc(t(c.lang, 'wf.changes'))}</h3><ul>${s.changes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '') + '</details>'
      + `<details open><summary>${esc(t(c.lang, 'wf.steps'))}</summary><ol class="steps">${s.steps.map((x) => `<li><strong>${esc(x.kind)}</strong>: ${esc(x.label)}${x.approval ? ` <span class="tag">${esc(t(c.lang, 'wf.needsApproval'))}</span>` : ''}${x.notes.map((n) => `<br><span class="muted">${esc(n)}</span>`).join('')}</li>`).join('')}</ol></details>` : '')
    + `<details><summary>${esc(t(c.lang, 'wf.history'))}</summary><ul class="list">${w.versions.map((x) =>
      `<li>${esc(t(c.lang, 'wf.version', { version: x.version }))} · ${esc(t(c.lang, `vstatus.${x.status}`))} · ${esc(x.by)}</li>`).join('')}</ul></details>`
    + (w.draftVersionId ? btn(c, 'wf.askOn', `/business/workflows/${w.id}/activate`, 'primary', `<input type="hidden" name="version" value="${esc(w.draftVersionId)}">`) : '')
    + (admin && w.rollbackTo !== null ? btn(c, 'wf.rollback', `/business/workflows/${w.id}/rollback`, 'danger') + ` <span class="muted">${esc(t(c.lang, 'wf.rollbackTo', { version: w.rollbackTo }))}</span>` : '')
    + '</section>';
}

export function businessPage(c: Ctx, v: BusinessView, ops: OpsView, n?: Notice): string {
  const names = new Map(v.nodes.map((x) => [x.id, x.label]));
  const diagram = v.nodes.length
    ? `<ul class="list">${v.nodes.map((x) => `<li><strong>${esc(x.label)}</strong> <span class="tag${x.status === 'active' ? ' on' : x.status === 'paused' ? ' paused' : ''}">${esc(t(c.lang, `status.${x.status}`))}</span>`
      + (x.unverified ? ` <span class="tag">${esc(t(c.lang, 'chat.unverified'))}</span>` : '')
      + `<br><span class="muted">${esc(t(c.lang, `nodekind.${x.kind}`))} · ${esc(t(c.lang, x.status === 'active' ? 'node.runs' : 'node.notRun'))}`
      + (x.evidence ? ` · ${esc(t(c.lang, 'node.evidence', { n: x.evidence }))}` : '')
      + (x.links.length ? ` · ${esc(t(c.lang, 'node.links', { names: x.links.map((l) => names.get(l) ?? '?').join(', ') }))}` : '') + '</span></li>').join('')}</ul>`
    : `<p>${esc(t(c.lang, 'diagram.empty'))}</p><form method="post" action="/business/setup"><button class="primary">${esc(t(c.lang, 'diagram.fromMail'))}</button></form>`
      + `<details><summary>${esc(t(c.lang, 'diagram.typeIt'))}</summary><form method="post" action="/business/setup">${field(c, 'diagram.prompt', '<textarea name="prompt" required></textarea>')}<button>${esc(t(c.lang, 'diagram.make'))}</button></form></details>`;
  // The running rules come first and are open. The rest is one tap away, folded, so the page stays calm.
  const fold = (key: string, body: string) => `<details class="fold"><summary>${esc(t(c.lang, key))}</summary>${body}</details>`;
  return page(c, t(c.lang, 'tab.business'), `<h1>${esc(t(c.lang, 'tab.business'))}</h1>${banner(n)}`
    + (v.nodes.length ? `<p class="muted">${esc(t(c.lang, 'biz.progress', { n: v.nodes.filter((x) => x.status === 'active').length, total: v.nodes.length }))}</p>` : '')
    + operationsBody(c, ops)
    + `<p class="muted"><a href="/helpers">${esc(t(c.lang, 'biz.helpersMoved'))}</a></p>`
    + fold('diagram.title', `<p class="muted">${esc(t(c.lang, 'diagram.intro'))}</p>${diagram}`)
    + fold('wf.title', v.workflows.length ? v.workflows.map((w) => workflowBlock(c, w, v.admin)).join('') : `<p>${esc(t(c.lang, 'wf.empty'))}</p>`), 'business');
}

// --- Business > Memory -------------------------------------------------------------------------

export interface MemoryView {
  admin: boolean; filter: { q: string; type: string; trust: string; tier: string };
  conflicts: { id: string; items: ItemView[] }[]; items: ItemView[]; more?: number; archived: boolean; tidyDays: number | null; memoryAccess: string;
  privacy: { off: string[]; rules: { id: string; rule: string }[] } | null; // admins only
}
const REASONS = ['wrong_value', 'wrong_source', 'outdated', 'wrong_entity', 'other'];
const TIERS = ['money', 'commitments', 'identity', 'general'];

export function memoryPage(c: Ctx, v: MemoryView, n?: Notice): string {
  const opt = (value: string, key: string, cur: string) => `<option value="${value}"${value === cur ? ' selected' : ''}>${esc(t(c.lang, key))}</option>`;
  const f = v.filter;
  const search = `<form method="get" action="/memory">${field(c, 'mem.search', `<input type="search" name="q" value="${esc(f.q)}" maxlength="200">`)}`
    + field(c, 'mem.type', `<select name="type">${opt('', 'mem.any', f.type)}${opt('document', 'lib.documents', f.type)}${opt('fact', 'lib.facts', f.type)}${opt('observation', 'mem.observations', f.type)}</select>`)
    + field(c, 'mem.trust', `<select name="trust">${opt('', 'mem.any', f.trust)}${['verified', 'employee_provided', 'agent_observed'].map((x) => opt(x, `trust.${x}`, f.trust)).join('')}</select>`)
    + field(c, 'mem.show', `<select name="show">${opt('', 'mem.show.live', v.archived ? 'archived' : '')}${opt('archived', 'mem.show.archived', v.archived ? 'archived' : '')}</select>`)
    + field(c, 'mem.risk', `<select name="tier">${opt('', 'mem.any', f.tier)}${TIERS.map((x) => opt(x, `tier.${x}`, f.tier)).join('')}</select>`)
    + `<button class="primary">${esc(t(c.lang, 'mem.searchButton'))}</button></form>`;
  const row = (i: ItemView) => {
    const fix = i.type !== 'document'
      ? `<details><summary>${esc(t(c.lang, 'mem.fix'))}</summary><form method="post" action="/memory/${i.id}/correct">`
        + field(c, 'mem.newValue', '<input name="value" required maxlength="500">')
        + field(c, 'mem.reason', `<select name="reason">${REASONS.map((x) => `<option value="${x}">${esc(t(c.lang, `mem.reason.${x}`))}</option>`).join('')}</select>`)
        + field(c, 'mem.note', '<input name="note" maxlength="500">') + `<button>${esc(t(c.lang, 'mem.fixSend'))}</button></form></details>`
      : v.admin && i.trust !== 'verified' ? btn(c, 'mem.verify', `/memory/${i.id}/verify`, 'primary') : '';
    const keep = !v.admin ? '' : i.state === 'archived' ? btn(c, 'mem.restore', `/memory/${i.id}/restore`) : i.type === 'document' ? btn(c, 'mem.archive', `/memory/${i.id}/archive`) : '';
    return itemRow(c, i).replace(/<\/li>$/, `${i.state === 'archived' ? '' : fix}${keep}</li>`);
  };
  const section = (title: string, items: string[], empty: string) => `<h3>${esc(title)}</h3>` + (items.length ? `<ul class="list">${items.join('')}</ul>` : `<p class="muted">${esc(t(c.lang, empty))}</p>`);
  const of = (type: string) => v.items.filter((i) => i.type === type).map(row);
  const sel = (name: string, value: string, opts: string[], key: (o: string) => string) =>
    `<select name="${name}">${opts.map((o) => `<option value="${o}"${o === value ? ' selected' : ''}>${esc(t(c.lang, key(o)))}</option>`).join('')}</select>`;
  const privacy = `<h2>${esc(t(c.lang, 'priv.title'))}</h2><p class="muted">${esc(t(c.lang, 'priv.intro'))}</p>`
    + (v.admin ? `<form method="post" action="/settings/approval">${field(c, 'rules.memory', sel('access', v.memoryAccess, ['any_employee', 'admin_only'], (o) => `access.${o}`))}<button class="primary">${esc(t(c.lang, 'settings.save'))}</button></form>`
      : `<p>${esc(t(c.lang, 'rules.memory'))}: ${esc(t(c.lang, `access.${v.memoryAccess}`))}</p>`);
  const p = v.privacy;
  const rules = !p ? `<p class="muted">${esc(t(c.lang, 'priv.employeeNote'))}</p>`
    : `<h3>${esc(t(c.lang, 'priv.always'))}</h3><ul class="list">${Object.keys(ALWAYS).map((k) => `<li>${esc(t(c.lang, `priv.cat.${k}`))}</li>`).join('')}</ul>`
    + `<h3>${esc(t(c.lang, 'priv.confidential'))}</h3><p class="muted">${esc(t(c.lang, 'priv.confidentialHint'))}</p>`
    + `<form method="post" action="/memory/privacy/categories">${Object.keys(SWITCHABLE).map((k) => `<p><label><input type="checkbox" name="on" value="${k}"${p.off.includes(k) ? '' : ' checked'}>${esc(t(c.lang, `priv.cat.${k}`))}</label></p>`).join('')}<button class="primary">${esc(t(c.lang, 'settings.save'))}</button></form>`
    + `<h3>${esc(t(c.lang, 'priv.rulesTitle'))}</h3><p class="muted">${esc(t(c.lang, 'priv.rulesHint'))}</p>`
    + `<ul class="list">${p.rules.length ? p.rules.map((x) => `<li>${esc(x.rule)}${btn(c, 'priv.remove', `/memory/privacy/rules/${x.id}/remove`)}</li>`).join('') : `<li class="muted">${esc(t(c.lang, 'priv.noRules'))}</li>`}</ul>`
    + `<form method="post" action="/memory/privacy/rules">${field(c, 'priv.ruleLabel', '<input name="rule" required maxlength="300">')}<button>${esc(t(c.lang, 'priv.addRule'))}</button></form>`;
  return page(c, t(c.lang, 'mem.title'), `<h1>${esc(t(c.lang, 'mem.title'))}</h1>${banner(n)}`
    + `<p class="muted">${esc(t(c.lang, 'lib.intro'))} ${esc(t(c.lang, 'mem.fixHint'))}</p>${privacy}${rules}<p class="muted">${esc(t(c.lang, 'mem.builtHint'))}</p><h2>${esc(t(c.lang, 'mem.libraryTitle'))}</h2>${search}`
    + (v.admin ? `<h3>${esc(t(c.lang, 'mem.tidyTitle'))}</h3><p class="muted">${esc(t(c.lang, 'mem.tidyHint'))}</p><form method="post" action="/memory/tidy">${field(c, 'mem.tidyDays', `<input name="days" type="number" min="1" max="3650" step="1" value="${v.tidyDays ?? ''}">`)}<button>${esc(t(c.lang, 'mem.tidyButton'))}</button></form>` : '')
    + section(t(c.lang, 'lib.conflicts'), v.conflicts.map((x) => `<li><strong>${esc(t(c.lang, 'lib.conflictHint'))}</strong><ul class="list">${x.items.map((i) => itemRow(c, i)).join('')}</ul></li>`), 'lib.noConflicts')
    + (v.more ? `<p class="muted" role="status">${esc(t(c.lang, 'mem.more', { n: String(v.more) }))}</p>` : '')
    + section(t(c.lang, 'lib.documents'), of('document'), 'mem.none') + section(t(c.lang, 'lib.facts'), of('fact'), 'mem.none') + section(t(c.lang, 'mem.observations'), of('observation'), 'mem.none'), 'memory');
}

// --- Settings ---------------------------------------------------------------------------------

export interface SettingsView {
  admin: boolean; mfaEnabled: boolean; mfaSecret?: string; warning: string | null; paused?: boolean; goals?: { id: string; kind: string; label: string; ok: boolean; offenders: string[] }[]; away?: { people: { id: string; name: string }[]; current: { who: string; until: Date | string } | null };
  members: { id: string; name: string; email: string; role: string; status: string; me: boolean }[];
  memoryAccess: string; margin: number | null; priceMove: number | null; languages: string[]; dailyLimit: number; computerMinutes: number; utcHours: number; fx?: { from: string; to: string; rate: number; as_of: string }[]; company?: { name: string; details: string; terms: string };
  connections: { id: string; provider: string; scopes: string[]; status: string }[]; flags: { flag: string; enabled: boolean }[]; at: Date | string;
  onboarding: { step: string; done: boolean }[]; stages: string[]; paymentsNeedCheck: boolean; sendingOn: boolean;
  mailboxes: { connection_id: string; auth: string; host: string; username: string; status: string; folders: string[]; sent_folders?: string[]; last_pull_at: Date | string | null; last_error: string | null }[];
  workplace: { connection_id: string; auth: string; username: string; status: string; canWrite: boolean; files: { id: string; name: string; kind: string }[]; calendars: { id: string; name: string }[]; last_sync_at: Date | string | null; last_error: string | null }[];
  picking?: { id: string; files: { id: string; name: string; folder: boolean }[]; calendars: { id: string; name: string }[]; suggested: string[] };
  oauthReady: string[]; openWeb: boolean; choosing?: { id: string; folders: string[] }; sites: { id: string; host: string; needs_person: boolean; last_read_at: Date | string | null; last_error: string | null }[];
}
const percent = (x: number | null) => x === null ? '' : String(Number((x * 100).toFixed(4)));

// Connecting a mailbox: an email address and one click for Google or Microsoft. The app-password way is folded away, and its mail
// server is worked out from the address.
function connectBox(c: Ctx, v: SettingsView): string {
  const address = field(c, 'mail.address', '<input name="username" type="email" required autocomplete="email">');
  const oauth = v.oauthReady.length
    ? `<form method="post" action="/settings/mailboxes/oauth/start">${address}<div class="actions">${v.oauthReady.map((o) => `<button class="primary" name="provider" value="${o}">${esc(t(c.lang, `mail.oauth.${o}`))}</button>`).join('')}</div></form><p class="muted">${esc(t(c.lang, 'mail.scopeNote'))}</p>`
    : '';
  const password = `<form method="post" action="/settings/mailboxes/connect">${address}${field(c, 'mail.password', '<input name="password" type="password" required autocomplete="new-password">')}`
    + `<details><summary>${esc(t(c.lang, 'mail.advanced'))}</summary>${field(c, 'mail.host', '<input name="host" autocomplete="off">')}${field(c, 'mail.port', '<input name="port" type="number" value="993" min="1" max="65535">')}</details>`
    + `<button class="primary">${esc(t(c.lang, 'mail.connectBtn'))}</button></form>`;
  return `<h3>${esc(t(c.lang, 'mail.connectTitle'))}</h3>${oauth}<details class="fold"${v.oauthReady.length ? '' : ' open'}><summary>${esc(t(c.lang, 'mail.otherWay'))}</summary><p class="muted">${esc(t(c.lang, 'mail.otherHint'))}</p>${password}</details>`;
}

// Files and calendar (Session 13B): what is connected, what was picked, and one click to read it. Only picked items are ever read.
function workplaceBox(c: Ctx, v: SettingsView): string {
  const pick = v.picking, li = (w: SettingsView['workplace'][number]) => `<li><strong>${esc(w.username)}</strong> · ${esc(w.auth)} · ${esc(t(c.lang, `cstatus.${w.status}`))} · ${esc(t(c.lang, w.canWrite ? 'wp.canSave' : 'wp.readOnly'))}`
    + `<br>${esc(t(c.lang, 'wp.files'))}: ${esc(w.files.length ? w.files.map((f) => f.name).join(', ') : t(c.lang, 'wp.noPicks'))}`
    + `<br>${esc(t(c.lang, 'wp.calendars'))}: ${esc(w.calendars.length ? w.calendars.map((x) => x.name).join(', ') : t(c.lang, 'wp.noPicks'))}`
    + `<br>${esc(t(c.lang, 'wp.lastSync'))}: ${esc(w.last_sync_at ? when(c, w.last_sync_at) : t(c.lang, 'mail.never'))}`
    + (w.last_error ? `<br><span role="alert">${esc(t(c.lang, 'mail.error'))}: ${esc(w.last_error)}</span>` : '')
    + (v.admin && w.status === 'connected' ? btn(c, 'wp.choose', `/settings/workplace/${w.connection_id}/choose`) + btn(c, 'wp.sync', `/settings/workplace/${w.connection_id}/sync`) + btn(c, 'conn.revoke', `/settings/connections/${w.connection_id}/revoke`, 'danger') : '')
    + (pick?.id === w.connection_id
      ? `<form method="post" action="/settings/workplace/${w.connection_id}/picks">`
        + pick.files.map((f) => `<p><label><input type="checkbox" name="file" value="${esc(JSON.stringify({ id: f.id, name: f.name, kind: f.folder ? 'folder' : 'file' }))}"${w.files.some((x) => x.id === f.id) || (!w.files.length && pick.suggested.includes(f.id)) ? ' checked' : ''}> ${esc(f.name)} (${esc(t(c.lang, f.folder ? 'wp.folder' : 'wp.file'))})${!w.files.length && pick.suggested.includes(f.id) ? ` <span class="muted">${esc(t(c.lang, 'wp.suggested'))}</span>` : ''}</label></p>`).join('')
        + pick.calendars.map((x) => `<p><label><input type="checkbox" name="calendar" value="${esc(JSON.stringify(x))}"${w.calendars.some((y) => y.id === x.id) ? ' checked' : ''}> ${esc(x.name)}</label></p>`).join('')
        + `<button class="primary">${esc(t(c.lang, 'wp.savePicks'))}</button></form>`
        + `<form method="post" action="/settings/workplace/${w.connection_id}/add">${field(c, 'wp.addById', '<input name="link" required autocomplete="off">')}<button>${esc(t(c.lang, 'wp.addByIdBtn'))}</button></form>`
      : '')
    + '</li>';
  const connect = v.admin && v.oauthReady.length
    ? `<h3>${esc(t(c.lang, 'wp.connectTitle'))}</h3><form method="post" action="/settings/workplace/oauth/start">${field(c, 'wp.address', '<input name="username" type="email" required autocomplete="email">')}`
      + `<p><label><input type="checkbox" name="write" value="1"> ${esc(t(c.lang, 'wp.allowSave'))}</label></p><div class="actions">${v.oauthReady.map((o) => `<button class="primary" name="provider" value="${o}">${esc(t(c.lang, `wp.oauth.${o}`))}</button>`).join('')}</div></form><p class="muted">${esc(t(c.lang, 'wp.scopeNote'))}</p>` : '';
  return `<h2>${esc(t(c.lang, 'wp.title'))}</h2><p class="muted">${esc(t(c.lang, 'wp.intro'))}</p><ul class="list">${v.workplace.length ? v.workplace.map(li).join('') : `<li>${esc(t(c.lang, 'wp.none'))}</li>`}</ul>${connect}`;
}

// One sign-in for mail, files and calendar (read only). The separate sections below stay for anyone who wants only one of them.
function signInAllBox(c: Ctx, v: SettingsView): string {
  if (!v.admin || !v.oauthReady.length) return '';
  return `<h2>${esc(t(c.lang, 'connect.title'))}</h2><p class="muted">${esc(t(c.lang, 'connect.intro'))}</p><form method="post" action="/settings/connect/oauth/start">${field(c, 'wp.address', '<input name="username" type="email" required autocomplete="email">')}`
    + `<div class="actions">${v.oauthReady.map((o) => `<button class="primary" name="provider" value="${o}">${esc(t(c.lang, `connect.with.${o}`))}</button>`).join('')}</div></form><p class="muted">${esc(t(c.lang, 'connect.note'))}</p>`;
}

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
    + `<p><a class="btn" href="/memory">${esc(t(c.lang, 'tab.memory'))}</a> <a class="btn" href="/filing">${esc(t(c.lang, 'filing.link'))}</a> <a class="btn" href="/business">${esc(t(c.lang, 'tab.business'))}</a>${v.admin ? ` <a class="btn" href="/settings/activity">${esc(t(c.lang, 'activity.link'))}</a> <a class="btn" href="/settings/money">${esc(t(c.lang, 'money.title'))}</a> <a class="btn" href="/settings/portals">${esc(t(c.lang, 'portals.link'))}</a>` : ''}</p>`
    + (v.admin ? `<details class="fold"${(v.goals ?? []).some((g) => !g.ok) ? ' open' : ''}><summary>${esc(t(c.lang, 'goals.title'))}</summary><p class="muted">${esc(t(c.lang, 'goals.intro'))}</p>`
      + ((v.goals ?? []).length ? `<ul class="list">${v.goals!.map((g) => `<li><strong>${esc(g.label)}</strong> <span class="tag${g.ok ? ' on' : ' paused'}">${esc(t(c.lang, g.ok ? 'goals.onTrack' : 'goals.off', { n: g.offenders.length }))}</span>${g.ok ? '' : `<br><span class="muted">${esc(g.offenders.slice(0, 5).join(', '))}</span>`} ${btn(c, 'goals.remove', `/settings/goals/${g.id}/remove`)}</li>`).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, 'goals.none'))}</p>`)
      + `<form method="post" action="/settings/goals/add">${field(c, 'goals.kind', sel('kind', 'reply_within_days', ['reply_within_days', 'quote_within_days', 'min_margin', 'collect_within_days'], (o) => `goals.kind.${o}`))}${field(c, 'goals.n', '<input name="n" type="number" min="0.1" step="any" required>')}<button class="primary">${esc(t(c.lang, 'goals.add'))}</button></form></details>` : '')
    + (v.admin ? `<section class="card"><h2>${esc(t(c.lang, 'pause.title'))}</h2><p class="muted">${esc(t(c.lang, 'pause.intro'))}</p>${v.paused ? btn(c, 'pause.resume', '/settings/pause/off', 'primary') : btn(c, 'pause.now', '/settings/pause/on', 'danger')}</section>` : '')
    + (v.away && (v.away.current || v.away.people.length) ? `<details class="fold"${v.away.current ? ' open' : ''}><summary>${esc(t(c.lang, 'away.title'))}</summary>${v.away.current
      ? `<p>${esc(t(c.lang, 'away.on', { who: v.away.current.who, when: when(c, v.away.current.until) }))}</p>${btn(c, 'away.end', '/settings/away/end', 'primary')}`
      : `<p class="muted">${esc(t(c.lang, 'away.intro'))}</p><form method="post" action="/settings/away">${field(c, 'away.who', `<select name="to" required>${v.away.people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>`)}${field(c, 'away.until', '<input name="until" type="date" required>')}<button class="primary">${esc(t(c.lang, 'away.set'))}</button></form>`}</details>` : '')
    + (v.admin ? `<details class="fold"><summary>${esc(t(c.lang, 'import.title'))}</summary><p class="muted">${esc(t(c.lang, 'import.intro'))}</p><form method="post" action="/settings/import">`
      + field(c, 'import.kind', sel('kind', 'clients', ['clients', 'prices'], (o) => `import.${o}`)) + field(c, 'import.paste', '<textarea name="text" rows="6" required></textarea>')
      + `<p class="muted">${esc(t(c.lang, 'import.headings'))}</p><button class="primary">${esc(t(c.lang, 'import.go'))}</button></form></details>` : '')
    + (v.admin ? `<h2>${esc(t(c.lang, 'mfa.title'))}</h2>${mfa}` : '')
    + `<h2>${esc(t(c.lang, 'members.title'))}</h2>${v.warning ? `<p class="banner" role="status">${esc(t(c.lang, 'members.warning'))}</p>` : ''}<ul class="list">${members}</ul>`
    + form('/settings/invite', `<h3>${esc(t(c.lang, 'members.invite'))}</h3>${field(c, 'login.email', '<input name="email" type="email" required>')}${field(c, 'members.role', sel('role', 'employee', ['employee', 'admin'], (o) => `role.${o}`))}`, 'members.sendInvite')
    + `<h2>${esc(t(c.lang, 'rules.title'))}</h2><p>${esc(t(c.lang, 'rules.auto'))}</p><p>${esc(t(c.lang, 'rules.mode'))}</p>`
    + (v.admin ? `<h2>${esc(t(c.lang, 'export.title'))}</h2><p class="muted">${esc(t(c.lang, 'export.intro'))}</p>${form('/settings/export', '', 'export.button')}` : '')
    + (v.admin ? `<h2>${esc(t(c.lang, 'stages.title'))}</h2><p class="muted">${esc(t(c.lang, 'stages.intro'))}</p>` + form('/settings/stages', field(c, 'stages.label', `<textarea name="stages" rows="8" required>${esc(v.stages.join('\n'))}</textarea>`), 'settings.save') : '')
    + (v.admin ? `<h2>${esc(t(c.lang, 'sending.title'))}</h2><p class="muted">${esc(t(c.lang, 'sending.hint'))}</p>` + form('/settings/sending', `<p><label><input type="checkbox" name="on" value="1"${v.sendingOn ? ' checked' : ''}> ${esc(t(c.lang, 'sending.setting'))}</label></p>`, 'settings.save') : '')
    + (v.admin ? `<h2>${esc(t(c.lang, 'pay.settingTitle'))}</h2>` + form('/settings/payments', `<p><label><input type="checkbox" name="on" value="1"${v.paymentsNeedCheck ? ' checked' : ''}> ${esc(t(c.lang, 'pay.setting'))}</label></p>`, 'settings.save') : '')
    + `<h2>${esc(t(c.lang, 'limit.title'))}</h2><p class="muted">${esc(t(c.lang, 'limit.intro'))}</p>`
    + (v.admin ? form('/settings/limit', field(c, 'limit.label', `<input name="limit" type="number" min="1" step="1" value="${v.dailyLimit}">`), 'settings.save') : `<p>${esc(t(c.lang, 'limit.label'))}: ${v.dailyLimit}</p>`)
    + (v.admin ? `<p class="muted">${esc(t(c.lang, 'limit.computerIntro'))}</p>` + form('/settings/computer-limit', field(c, 'limit.computerLabel', `<input name="minutes" type="number" min="1" step="1" value="${v.computerMinutes}">`), 'settings.save') + `<h2>${esc(t(c.lang, 'tz.title'))}</h2><p class="muted">${esc(t(c.lang, 'tz.intro'))}</p>` + form('/settings/timezone', field(c, 'tz.label', `<input name="hours" type="number" min="-12" max="14" step="0.25" value="${v.utcHours}">`), 'settings.save') : '')
    + (v.admin ? `<h2>${esc(t(c.lang, 'company.title'))}</h2><p class="muted">${esc(t(c.lang, 'company.intro'))}</p>` + form('/settings/company', field(c, 'company.name', `<input name="name" maxlength="120" value="${esc(v.company?.name ?? '')}">`) + field(c, 'company.details', `<textarea name="details" rows="4" maxlength="1000">${esc(v.company?.details ?? '')}</textarea>`) + field(c, 'company.terms', `<textarea name="terms" rows="4" maxlength="2000">${esc(v.company?.terms ?? '')}</textarea>`), 'settings.save') : '')
    + (v.admin ? `<h2>${esc(t(c.lang, 'fx.title'))}</h2><p class="muted">${esc(t(c.lang, 'fx.intro'))}</p>${(v.fx ?? []).length ? `<ul class="list">${v.fx!.map((r) => `<li>1 ${esc(r.from)} = ${esc(r.rate)} ${esc(r.to)} <span class="muted">${esc(t(c.lang, 'fx.asOf', { date: r.as_of }))}</span></li>`).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, 'fx.none'))}</p>`}` + form('/settings/fx', field(c, 'fx.from', '<input name="from" maxlength="3" size="4" required>') + field(c, 'fx.to', '<input name="to" maxlength="3" size="4" required>') + field(c, 'fx.rate', '<input name="rate" type="number" step="any" min="0" required>'), 'settings.save') : '')
    + `<h2>${esc(t(c.lang, 'margin.title'))}</h2><p class="muted">${esc(t(c.lang, 'margin.intro'))}</p>`
    + (v.admin ? form('/settings/thresholds', field(c, 'margin.margin', `<input name="margin" type="number" step="any" min="0" value="${esc(percent(v.margin))}">`) + field(c, 'margin.move', `<input name="move" type="number" step="any" min="0" value="${esc(percent(v.priceMove))}">`), 'settings.save')
      : `<p>${esc(t(c.lang, 'margin.margin'))}: ${esc(v.margin === null ? unset : `${percent(v.margin)}%`)}</p><p>${esc(t(c.lang, 'margin.move'))}: ${esc(v.priceMove === null ? unset : `${percent(v.priceMove)}%`)}</p>`)
    + `<h2>${esc(t(c.lang, 'conn.title'))}</h2><p class="muted">${esc(t(c.lang, 'conn.intro'))}</p>`
    + `<ul class="list">${v.connections.filter((x) => !['mailbox', 'google_workspace', 'microsoft_365'].includes(x.provider)).length ? v.connections.filter((x) => !['mailbox', 'google_workspace', 'microsoft_365'].includes(x.provider)).map((x) => `<li>${esc(x.provider)} · ${esc(t(c.lang, `cstatus.${x.status}`))} · ${esc(x.scopes.join(', '))}${v.admin && x.status === 'connected' ? btn(c, 'conn.revoke', `/settings/connections/${x.id}/revoke`, 'danger') : ''}</li>`).join('') : `<li>${esc(t(c.lang, 'conn.none'))}</li>`}</ul>`
    + signInAllBox(c, v)
    + `<h2>${esc(t(c.lang, 'mail.title'))}</h2><p class="muted">${esc(t(c.lang, 'mail.intro'))}</p>`
    + `<ul class="list">${v.mailboxes.length ? v.mailboxes.map((m) => `<li><strong>${esc(m.username)}</strong> · ${esc(m.host)} · ${esc(t(c.lang, `cstatus.${m.status}`))}`
      + `<br>${esc(t(c.lang, 'mail.folders'))}: ${esc(m.folders.length ? m.folders.join(', ') : t(c.lang, 'mail.noFolders'))}`
      + `<br>${esc(t(c.lang, 'mail.lastPull'))}: ${esc(m.last_pull_at ? when(c, m.last_pull_at) : t(c.lang, 'mail.never'))}`
      + (m.last_error ? `<br><span role="alert">${esc(t(c.lang, 'mail.error'))}: ${esc(m.last_error)}</span>` : '')
      + (v.admin && m.status === 'connected' ? btn(c, 'mail.loadFolders', `/settings/mailboxes/${m.connection_id}/folders/load`) + btn(c, 'mail.testMail', `/settings/mailboxes/${m.connection_id}/testmail`) + btn(c, 'mail.pull', `/settings/mailboxes/${m.connection_id}/pull`) + form(`/settings/mailboxes/${m.connection_id}/older`, field(c, 'mail.olderQ', '<input name="q" required maxlength="200">'), 'mail.older') + btn(c, 'conn.revoke', `/settings/connections/${m.connection_id}/revoke`, 'danger') : '')
      + (v.choosing?.id === m.connection_id ? form(`/settings/mailboxes/${m.connection_id}/folders/save`, v.choosing.folders.map((f) => `<p><label><input type="checkbox" name="folder" value="${esc(f)}"${m.folders.includes(f) ? ' checked' : ''}>${esc(f)}</label></p>`).join('')
        + `<p class="muted">${esc(t(c.lang, 'mail.sentFolders'))}</p>` + v.choosing.folders.map((f) => `<p><label><input type="checkbox" name="sent" value="${esc(f)}"${m.sent_folders?.includes(f) ? ' checked' : ''}>${esc(f)}</label></p>`).join(''), 'mail.saveFolders') : '')
      + '</li>').join('') : `<li>${esc(t(c.lang, 'mail.none'))}</li>`}</ul>`
    + `<h3>${esc(t(c.lang, 'mail.notice.title'))}</h3><p>${esc(t(c.lang, v.mailboxes.length ? 'mail.notice.body' : 'mail.notice.none'))}</p>`
      + (v.mailboxes.length ? `<ul class="list">${v.mailboxes.map((m) => `<li>${esc(m.username)}${m.status === 'connected' ? '' : ` · ${esc(t(c.lang, `cstatus.${m.status}`))}`}</li>`).join('')}</ul>` : '')
    + (v.admin ? connectBox(c, v) : '')
    + workplaceBox(c, v)
    + `<h2>${esc(t(c.lang, 'sites.title'))}</h2><p class="muted">${esc(t(c.lang, 'sites.intro'))}</p>`
    + `<ul class="list">${v.sites.length ? v.sites.map((x) => `<li><strong>${esc(x.host)}</strong> · ${esc(t(c.lang, 'mail.lastPull'))}: ${esc(x.last_read_at ? when(c, x.last_read_at) : t(c.lang, 'mail.never'))}`
      + (x.last_error ? `<br><span role="alert">${esc(t(c.lang, 'mail.error'))}: ${esc(x.last_error)}</span>` : '')
      + (v.admin ? btn(c, 'sites.remove', `/settings/sites/${x.id}/remove`) : '') + '</li>').join('') : `<li class="muted">${esc(t(c.lang, 'sites.none'))}</li>`}</ul>`
    + (v.admin ? form('/settings/openweb', `<p><label><input type="checkbox" name="on" value="yes"${v.openWeb ? ' checked' : ''}>${esc(t(c.lang, 'sites.open'))}</label></p>`, 'settings.save') : '')
    + (v.admin ? form('/settings/sites/add', field(c, 'sites.address', '<input name="host" required autocomplete="off" placeholder="prices.example.com">'), 'sites.add') : '')
    + `<ul class="list">${v.flags.map((x) => `<li>${esc(t(c.lang, `flag.${x.flag}`))} · ${esc(t(c.lang, x.enabled ? 'flag.on' : 'flag.off'))}</li>`).join('')}</ul>`
    + `<h2>${esc(t(c.lang, 'lang.title'))}</h2><p class="muted">${esc(t(c.lang, 'lang.intro'))}</p>`
    + (v.admin ? form('/settings/languages', ['en', 'ms', 'zh'].map((l) => `<p><label><input type="checkbox" name="lang" value="${l}"${v.languages.includes(l) ? ' checked' : ''}>${esc(t(c.lang, `lang.${l}`))}</label></p>`).join(''), 'settings.save')
      : `<p>${esc(v.languages.map((l) => t(c.lang, `lang.${l}`)).join(', '))}</p>`)
    + `<h2>${esc(t(c.lang, 'early.title'))}</h2><p>${esc(t(c.lang, 'early.body'))}</p><p class="muted">${esc(when(c, v.at))}</p>`, 'settings');
}

export const inviteDonePage = (c: Ctx, email: string, link: string, emailed = false) => page(c, t(c.lang, 'tab.settings'),
  `<h1>${esc(t(c.lang, 'members.invited'))}</h1><p>${esc(t(c.lang, 'members.inviteCode', { email }))}</p><p><a href="${esc(link)}">${esc(link)}</a></p>${emailed ? `<p role="status">${esc(t(c.lang, 'members.emailed', { email }))}</p>` : ''}<p class="muted">${esc(t(c.lang, 'members.inviteHint'))}</p><p><a href="/settings">${esc(t(c.lang, 'settings.back'))}</a></p>`, 'settings');
