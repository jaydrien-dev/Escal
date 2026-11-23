import { GRANTABLE } from '../chat/briefing.ts';
import { ALLOWANCE_CURRENCIES } from '../chat/autopilot.ts';
import { ALWAYS, privacyOn, SWITCHABLE } from '../memory/privacy.ts';
import type { Answer } from '../memory/lookup.ts';
import type { Connector } from '../integrations/status.ts';
import type { FilingView } from '../agents/filing.ts';
import { filingTreeHtml } from './filing.ts';
import { blocksHtml, searchHeader } from './lookup-page.ts';
import { icon } from './icons.ts';
import { COMPOSER_SCRIPT } from './composer.ts';
import { HOME_SCRIPT, ROOM_SCRIPT, roomPanel } from './room.ts';
import type { FormRequest } from '../chat/forms.ts';
import { formCards } from './formcard.ts';
import { jobCards, type RunStrip } from './jobcards.ts';
import { PUSH_SCRIPT } from './live.ts';
import { LANGS, LANG_NAMES, t } from './i18n.ts';
import { orgTabs } from './org.ts';
import { esc, page, when, type Ctx } from './pages.ts';
import { richText } from './rich.ts';
import { layoutSwitch, SCREEN_SCRIPT, screenStage, type HomeFacts } from './screenview.ts';

// Chat, Business and Settings (Session 12). Same rules as pages.ts: plain words, no code, escaped text, forms only.
export type Notice = { ok: string } | { error: string };
export const banner = (n?: Notice) => !n ? '' : 'error' in n ? `<p class="banner error" role="alert">${esc(n.error)}</p>` : `<p class="banner" role="status">${esc(n.ok)}</p>`;
const agentName = (c: Ctx, k: string) => t(c.lang, `agent.${k === 'strategy' ? 'admin' : k}`); // rows from before Strategy joined Admin say strategy
export const btn = (c: Ctx, key: string, action: string, cls = '', extra = '') => `<form method="post" action="${action}" class="inline">${extra}<button${cls ? ` class="${cls}"` : ''}>${esc(t(c.lang, key))}</button></form>`;
const field = (c: Ctx, key: string, input: string) => `<p><label>${esc(t(c.lang, key))}${input}</label></p>`;

// --- Chat -------------------------------------------------------------------------------------

export interface ChatView {
  roomOpen?: boolean;
  briefed?: boolean;
  home?: HomeFacts; mode: 'home' | 'all' | 'session' | 'client'; hasMore: boolean; voice: boolean; prefill?: string; forms?: FormRequest[]; jobs?: RunStrip[];
  sessions: { id: string; title: string; last: Date | string; agents: string[]; client?: { id: string; stage: string; by?: string | null; mine?: boolean } }[];
  messages: { role: 'user' | 'agent'; content: string; label: string | null; agent: string | null; by?: string | null; waiting?: string | null; editText?: string | null; bulk?: boolean }[];
  current: { id: string | null; title: string | null; sends?: boolean | null /* will "Do it" email the client (sending is on and the client has an address)? null: not a client's chat */; context?: { percent: number; used: number; limit: number }; client?: { by: string | null; email: string | null; stage: string; stages: string[]; undo?: string | null; people: { id: string; name: string }[]; jobs: { id: string; title: string; status: 'open' | 'done' }[]; requests: { id: string; reference: string; title: string; stage: string; status: string }[]; notes: { id: string; text: string }[]; access: { id: string; name: string }[]; payments: { id: string; amount: string | number | null; currency: string | null; note: string | null; status: string }[]; repeat?: { every: number; monthDay?: number | null; next: string } | null; admin: boolean } };
}
const agentKey = (k: string) => k;
// Under a waiting preview: it has not been sent, and what the button will really do.
const consequence = (c: Ctx, v: ChatView) => v.current.sends === undefined || v.current.sends === null ? '' : `<p class="consq"><span class="tag">${esc(t(c.lang, 'consq.notSent'))}</span> <span class="muted">${esc(t(c.lang, v.current.sends ? 'consq.sends' : 'consq.quiet'))}</span></p>`;
const AGENT_KEYS = ['sales', 'admin', 'secretary', 'marketing', 'research', 'accounting'];

// One dot per agent, coloured by a placeholder token (the colours are not approved yet). The name is always available as text.
const dot = (c: Ctx, k: string) => `<span class="adot a-${k}" role="img" aria-label="${esc(agentName(c, k))}" title="${esc(agentName(c, k))}"></span>`;
const stageTag = (x: ChatView['sessions'][number]) => x.client ? ` <span class="stage">${esc(x.client.stage)}</span>` : '';
const byTag = (c: Ctx, x: ChatView['sessions'][number]) => x.client && x.client.mine === false ? ` <span class="muted">${esc(x.client.by ? t(c.lang, 'chat.byName', { name: x.client.by }) : t(c.lang, 'chat.byMail'))}</span>` : '';
const sessionRow = (c: Ctx, x: ChatView['sessions'][number]) =>
  `<li><a href="/chat/t/${x.id}">${esc(x.title)}</a>${stageTag(x)}${byTag(c, x)} <span class="adots">${x.agents.map((k) => dot(c, k)).join('')}</span> <a class="del" href="/chat/t/${x.id}/delete" aria-label="${esc(t(c.lang, 'chat.delete'))}" title="${esc(t(c.lang, 'chat.delete'))}">${icon('trash')}</a><br><span class="muted">${esc(t(c.lang, 'chat.lastActive', { when: when(c, x.last) }))}</span></li>`;

// Clients first, with their stage, then the other chats, each under its own heading so the two never mix.
const groups = (c: Ctx, list: ChatView['sessions'], row: (x: ChatView['sessions'][number]) => string, cls = 'list') => {
  const cl = list.filter((x) => x.client && x.client.mine !== false), others = list.filter((x) => x.client && x.client.mine === false), other = list.filter((x) => !x.client);
  const block = (key: string, xs: typeof list) => `<h2>${esc(t(c.lang, key))}</h2>` + (xs.length ? `<ul class="${cls}">${xs.map(row).join('')}</ul>` : `<p class="muted">${esc(t(c.lang, key === 'chat.clients' ? 'chat.noClients' : 'chat.noSessions'))}</p>`);
  // Clients someone else brought in sit in their own part, with who brought each one. Opening one and saying what you need makes it yours as well.
  const pool = others.length ? `<h2>${esc(t(c.lang, 'chat.otherClients'))}</h2><p class="muted">${esc(t(c.lang, 'chat.otherClientsHint'))}</p><ul class="${cls}">${others.map(row).join('')}</ul>` : '';
  return block('chat.clients', cl) + pool + block('chat.otherChats', other);
};

/** Delete a session: one plain question first (no script needed). The session is hidden, never erased. */
export const deletePage = (c: Ctx, title: string, id: string) => page(c, t(c.lang, 'chat.delete'), `<h1>${esc(t(c.lang, 'chat.delete'))}</h1><p><strong>${esc(title)}</strong></p><p>${esc(t(c.lang, 'chat.deleteAsk'))}</p><form method="post" action="/chat/t/${esc(id)}/delete" class="actions"><button class="danger">${esc(t(c.lang, 'chat.deleteYes'))}</button> <a class="btn" href="/chat/t/${esc(id)}">${esc(t(c.lang, 'chat.deleteKeep'))}</a></form>`, 'chat');

export function chatPage(c: Ctx, v: ChatView, n?: Notice): string {
  const title = t(c.lang, 'tab.chat');
  if (v.mode === 'home') {
    return page(c, title, `<div class="chat-home">${banner(n)}<h1>${esc(t(c.lang, 'chat.homeTitle'))}</h1><p class="muted">${esc(t(c.lang, 'chat.homeHint'))}</p>`
      + `<form method="post" action="/chat/pull" class="pullform"><button class="primary">${esc(t(c.lang, 'chat.pull'))}</button> <span class="muted">${esc(t(c.lang, 'chat.pullHint'))}</span></form><p class="muted">${esc(t(c.lang, 'chat.or'))}</p>`
      + `<form method="post" action="/chat/briefing" class="briefstart" data-rec="${esc(t(c.lang, 'chat.voiceRec'))}" data-busy="${esc(t(c.lang, 'chat.voiceBusy'))}" data-fail="${esc(t(c.lang, 'chat.voiceFail'))}" data-denied="${esc(t(c.lang, 'chat.voiceDenied'))}" data-novoice="${esc(t(c.lang, 'chat.micSoon'))}"><h2>${esc(t(c.lang, 'chat.briefTitle'))}</h2><p class="muted">${esc(t(c.lang, 'chat.briefHint'))}</p>`
      + `<p><label class="sr" for="goal">${esc(t(c.lang, 'chat.briefTitle'))}</label><textarea id="goal" name="text" class="bigbox" required maxlength="1000" rows="8" placeholder="${esc(t(c.lang, 'chat.briefPlaceholder'))}">${esc(v.prefill ?? '')}</textarea></p>`
      + `<p><button type="button" class="room-mic"${v.voice ? '' : ' disabled aria-disabled="true"'} aria-pressed="false" title="${esc(t(c.lang, 'room.say'))}" aria-label="${esc(t(c.lang, 'room.say'))}">${icon('mic')}<span>${esc(t(c.lang, 'room.say'))}</span></button> <button class="primary">${esc(t(c.lang, 'chat.briefButton'))}</button></p><p class="muted voice-note" role="status" aria-live="polite"></p></form>`
      + `<div data-live-zone="side" data-live-topics="chat">${groups(c, v.sessions, (x) => sessionRow(c, x))}</div>`
      + (v.hasMore ? `<p><a class="btn" href="/chat/all">${esc(t(c.lang, 'chat.viewAll'))}</a></p>` : '') + `<script>${HOME_SCRIPT}</script><script>${PUSH_SCRIPT}</script></div>`, 'chat');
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
    // The helpers talking to each other show as states only, in order, like a group chat with the words left out (founder, 20 Nov 2026).
    if (m.label === 'state') {
      const [kind = 'thinking', ...rest] = m.content.split(':'), detail = rest.join(':');
      const other = kind === 'talking' ? agentName(c, detail) : detail ? `: ${detail}` : '';
      return `<li class="b state">${avatar(k)}<span class="st-line st-${esc(kind)}">${esc(t(c.lang, `state.${kind}`, { agent: k ? agentName(c, k) : t(c.lang, 'chat.helper'), other }))}</span></li>`;
    }
    return m.role === 'user'
      ? `<li class="b user"><div class="bubble"><p class="msg-text">${esc(m.content)}</p></div>${k ? `<p class="sent">${esc(t(c.lang, 'chat.handledBy', { agent: agentName(c, k) }))}</p>` : ''}</li>`
      : `<li class="b agent">${avatar(k)}<div class="bubble"><p class="msg-meta">${esc(t(c.lang, 'inbox.from', { agent: k ? agentName(c, k) : t(c.lang, 'chat.helper') }))}${m.label === 'unverified' ? ` · <strong>${esc(t(c.lang, 'chat.unverified'))}</strong>` : ''}</p>${richText(m.content, `${base}/send`, t(c.lang, 'chat.send'))}${m.waiting ? `<div class="actions">${btn(c, m.bulk ? 'client.doAll' : 'client.doIt', `${base}/${m.bulk ? 'doall' : 'do'}`, 'primary', `<input type="hidden" name="approval" value="${esc(m.waiting)}">`)}${m.bulk ? '' : btn(c, 'client.notThis', `${base}/no`, '', `<input type="hidden" name="approval" value="${esc(m.waiting)}">`)}</div>${consequence(c, v)}${m.editText ? `<details class="fold"><summary>${esc(t(c.lang, 'client.editFirst'))}</summary><form method="post" action="${base}/do"><input type="hidden" name="approval" value="${esc(m.waiting)}"><p><textarea name="edited" rows="8" maxlength="4000" required>${esc(m.editText)}</textarea></p><p><label>${esc(t(c.lang, 'client.editReason'))}<input name="reason" maxlength="300"></label></p><button class="primary">${esc(t(c.lang, 'client.editSave'))}</button></form></details>` : ''}` : ''}</div></li>`;
  };
  const side = `<aside class="chat-side" data-live-zone="side" data-live-topics="chat" aria-label="${esc(t(c.lang, 'chat.allTitle'))}"><a class="btn" href="/chat">${esc(t(c.lang, 'chat.newChat'))}</a>`
    + `<ul class="side-list">${v.sessions.filter((x, i) => i < 40 || x.id === v.current.id).map((x) => `<li>${x.id === v.current.id ? `<a href="/chat/t/${x.id}" aria-current="page">` : `<a href="/chat/t/${x.id}">`}<span class="side-title">${esc(x.title)}</span>${x.client ? `<span class="stage">${esc(x.client.stage)}</span>` : ''}`
      + `<span class="adots">${x.agents.map((k) => dot(c, k)).join('')}</span></a></li>`).join('')}</ul></aside>`;
  const stage = v.current.client?.stage ?? '';
  const next = ['Quoted', 'Waiting'].includes(stage) ? 'confirmation' : ['Confirmed', 'Prepared', 'Delivered'].includes(stage) ? 'reminder' : null;
  const suggest = next ? `<div class="actions suggest">${btn(c, next === 'confirmation' ? 'client.suggestConfirm' : 'client.suggestRemind', `${base}/prepare`, '', `<input type="hidden" name="kind" value="${next}">`)}</div>` : '';
  const compose = (action: string, brief: boolean, scripts = true) => `<form class="composer" method="post" action="${base}/${action}"${brief ? '' : ' enctype="multipart/form-data"'} data-typing="${esc(t(c.lang, 'chat.typing'))}" data-offline="${esc(t(c.lang, 'chat.offline'))}" data-rec="${esc(t(c.lang, 'chat.voiceRec'))}" data-busy="${esc(t(c.lang, 'chat.voiceBusy'))}" data-fail="${esc(t(c.lang, 'chat.voiceFail'))}" data-denied="${esc(t(c.lang, 'chat.voiceDenied'))}">`
    + `<label class="sr" for="msg">${esc(t(c.lang, 'chat.message'))}</label><textarea id="msg" name="text" rows="2" maxlength="4000" placeholder="${esc(t(c.lang, brief ? 'briefing.placeholder' : v.current.client || v.briefed ? 'chat.placeholderBriefed' : 'chat.placeholder'))}">${esc(v.prefill ?? '')}</textarea>`
    + `<div class="composer-bar">${brief ? '' : `<label class="iconbtn attach" title="${esc(t(c.lang, 'chat.attach'))}">${icon('attach')}<span class="sr">${esc(t(c.lang, 'chat.attach'))}</span><input type="file" name="file" class="sr"></label><span class="filename" aria-live="polite"></span>`}`
    + (v.voice
      ? `<button type="button" class="iconbtn mic" aria-pressed="false" title="${esc(t(c.lang, 'chat.mic'))}" aria-label="${esc(t(c.lang, 'chat.mic'))}">${icon('mic')}</button>`
      : `<button type="button" class="iconbtn mic" disabled aria-disabled="true" title="${esc(t(c.lang, 'chat.micSoon'))}" aria-label="${esc(t(c.lang, 'chat.micSoon'))}">${icon('mic')}</button>`)
    + `<button class="primary send" aria-label="${esc(t(c.lang, 'chat.send'))}">${icon('send')}<span class="send-text">${esc(t(c.lang, brief ? 'briefing.call' : 'chat.send'))}</span></button>${brief ? `<button class="danger" formaction="${base}/endbrief" formnovalidate>${esc(t(c.lang, 'briefing.stop'))}</button>` : ''}</div>`
    + `<p id="voice-status" class="muted voice-status" role="status" aria-live="polite"></p></form><script>${COMPOSER_SCRIPT}</script>${scripts ? `<script>${PUSH_SCRIPT}</script><script>${SCREEN_SCRIPT}</script>` : ''}`;
  const composer = compose('send', false);
  const briefBar = `<div class="briefbar"><button type="button" class="primary" data-room="open">${esc(t(c.lang, 'briefing.call'))}</button><p class="muted">${esc(t(c.lang, 'briefing.hint'))}</p></div>${roomPanel(c, base, { voice: !!v.voice, open: !!v.roomOpen })}<script>${ROOM_SCRIPT}</script><script>${PUSH_SCRIPT}</script><script>${SCREEN_SCRIPT}</script>`;
  return page(c, title, `<div class="chat-shell" data-layout="side">${side}${screenStage(c, v.current.id ?? '', v.home)}<section class="chat-main"><header class="chat-head"><a class="chat-back" href="/chat/all">${esc(t(c.lang, 'chat.chats'))}</a><h1>${esc(v.current.title ?? '')}${v.current.client ? ` <span class="stage">${esc(v.current.client.stage)}</span>` : ''}</h1>${layoutSwitch(c)}${v.current.client ? `<a class="btn" href="${base}/client">${esc(t(c.lang, 'client.details'))}</a>` : ''}</header>${v.current.context ? `<form method="post" action="${base}/send" class="inline ctx" data-live-zone="ctx" data-live-topics="chat"><span class="muted" role="status">${esc(t(c.lang, 'ctx.used', { pct: String(v.current.context.percent), used: String(v.current.context.used), limit: String(v.current.context.limit) }))}</span> <input type="hidden" name="text" value="/compact"><button>${esc(t(c.lang, 'ctx.compact'))}</button></form>` : ''}`
    + `<div class="chat-scroll" tabindex="0" aria-label="${esc(t(c.lang, 'chat.history'))}"><div class="chat-inner" data-live-zone="chat">${banner(n)}${jobCards(c, v.current.id ?? '', v.jobs ?? [])}`
    + (v.messages.length ? `<ol class="bubbles">${v.messages.map(bubble).join('')}</ol>` : `<p class="muted">${esc(t(c.lang, 'chat.empty'))}</p>`) + `${suggest}</div></div><div class="formzone" data-live-zone="forms" data-live-topics="chat">${formCards(c, v.forms ?? [])}</div>${v.current.client || v.briefed ? briefBar + compose('send', false, false) : composer}</section></div>`, 'chat');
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
export interface TeamLine { agent: string; goal: string; status: string; turns: number; calls: number; child: boolean }
export interface BusinessView {
  admin: boolean; nodes: NodeView[]; agents: { key: string; paused: boolean }[]; team: TeamLine[]; loops?: { id: string; title: string; agent: string; goal: string; reads: string[]; usesModel: boolean; on: boolean; stopped: boolean; dismissed: number; last: { status: string; at: Date | string } | null }[];
}

const itemRow = (c: Ctx, i: ItemView) => `<li><strong>${esc(i.label)}</strong>${i.value ? `: ${esc(i.value)}` : ''}<br><span class="tag">${esc(t(c.lang, `trust.${i.trust}`))}</span>`
  + (i.tier ? ` <span class="tag">${esc(t(c.lang, 'lib.tier', { tier: t(c.lang, `tier.${i.tier}`) }))}</span>` : '')
  + (i.restricted ? ` <span class="tag">${esc(t(c.lang, 'lib.restricted'))}</span>` : '')
  + (i.state !== 'live' ? ` <span class="tag">${esc(t(c.lang, `mem.state.${i.state}`))}</span>` : '')
  + (i.valid ? `<br><span class="muted">${esc(i.valid)}</span>` : '')
  + (i.source ? ` <a href="${esc(i.source)}">${esc(t(c.lang, 'card.source'))}</a>` : '') + '</li>';

export function businessPage(c: Ctx, v: BusinessView, n?: Notice): string {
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
    + fold('diagram.title', `<p class="muted">${esc(t(c.lang, 'diagram.intro'))}</p>${diagram}`), 'business');
}

// --- Business > Memory -------------------------------------------------------------------------

export interface MemoryView {
  admin: boolean; filter: { q: string; type: string; trust: string; tier: string };
  conflicts: { id: string; items: ItemView[] }[]; items: ItemView[]; more?: number; archived: boolean; tidyDays: number | null; memoryAccess: string;
  privacy: { off: string[]; rules: { id: string; rule: string }[] } | null; // admins only
  // One page for everything the business keeps (founder, 16 Nov 2026): Search (default), Browse (the tree and the full lists) and Privacy.
  view: 'search' | 'browse' | 'privacy'; q: string; plain: boolean; kinds: string[]; understood: string; answer: Answer; filing: FilingView;
}
const REASONS = ['wrong_value', 'wrong_source', 'outdated', 'wrong_entity', 'other'];
const TIERS = ['money', 'commitments', 'identity', 'general'];

export function memoryPage(c: Ctx, v: MemoryView, n?: Notice): string {
  const opt = (value: string, key: string, cur: string) => `<option value="${value}"${value === cur ? ' selected' : ''}>${esc(t(c.lang, key))}</option>`;
  const f = v.filter;
  const search = `<form method="get" action="/memory"><input type="hidden" name="view" value="browse">${field(c, 'mem.search', `<input type="search" name="q" value="${esc(f.q)}" maxlength="200">`)}`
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
  const privacy = `<h2>${esc(t(c.lang, 'priv.title'))}</h2>${privacyOn() ? '' : `<p class="banner" role="status">${esc(t(c.lang, 'priv.off'))}</p>`}<p class="muted">${esc(t(c.lang, 'priv.intro'))}</p>`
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
  const fixForm = (id: string) => `<details><summary>${esc(t(c.lang, 'lookup.fix'))}</summary><form method="post" action="/memory/${id}/correct">`
    + field(c, 'mem.newValue', '<input name="value" required maxlength="500">')
    + field(c, 'mem.reason', `<select name="reason">${REASONS.map((x) => `<option value="${x}">${esc(t(c.lang, `mem.reason.${x}`))}</option>`).join('')}</select>`)
    + field(c, 'mem.note', '<input name="note" maxlength="500">') + `<button>${esc(t(c.lang, 'mem.fixSend'))}</button></form></details>`;
  const head = `${orgTabs(c, 'memory', v.admin)}<h1>${esc(t(c.lang, 'mem.title'))}</h1>${banner(n)}` + searchHeader(c, { q: v.q, plain: v.plain, kinds: v.kinds, view: v.view, understood: v.understood });
  if (v.view === 'search') {
    return page(c, t(c.lang, 'mem.title'), head + (v.answer.empty ? `<p class="muted" role="status">${esc(t(c.lang, 'mem.nothing'))}</p>` : blocksHtml(c, v.answer, fixForm)), 'memory');
  }
  if (v.view === 'privacy') return page(c, t(c.lang, 'mem.title'), head + `${privacy}${rules}<p class="muted">${esc(t(c.lang, 'mem.builtHint'))}</p>`, 'memory');
  return page(c, t(c.lang, 'mem.title'), head
    + `<p class="muted">${esc(t(c.lang, 'lib.intro'))} ${esc(t(c.lang, 'mem.fixHint'))}</p>`
    + `<h2>${esc(t(c.lang, 'filing.title'))}</h2><p class="muted">${esc(t(c.lang, 'filing.intro'))}</p>${v.filing.entries.length ? filingTreeHtml(v.filing) : `<p class="muted">${esc(t(c.lang, 'filing.empty'))}</p>`}`
    + `<p class="actions"><a class="btn" href="/filing/export.csv">${esc(t(c.lang, 'filing.csv'))}</a> <a class="btn" href="/filing/export.json">${esc(t(c.lang, 'filing.json'))}</a></p><h2>${esc(t(c.lang, 'mem.libraryTitle'))}</h2>${search}`
    + (v.admin ? `<h3>${esc(t(c.lang, 'mem.tidyTitle'))}</h3><p class="muted">${esc(t(c.lang, 'mem.tidyHint'))}</p><form method="post" action="/memory/tidy">${field(c, 'mem.tidyDays', `<input name="days" type="number" min="1" max="3650" step="1" value="${v.tidyDays ?? ''}">`)}<button>${esc(t(c.lang, 'mem.tidyButton'))}</button></form>` : '')
    + section(t(c.lang, 'lib.conflicts'), v.conflicts.map((x) => `<li><strong>${esc(t(c.lang, 'lib.conflictHint'))}</strong><ul class="list">${x.items.map((i) => itemRow(c, i)).join('')}</ul></li>`), 'lib.noConflicts')
    + (v.more ? `<p class="muted" role="status">${esc(t(c.lang, 'mem.more', { n: String(v.more) }))}</p>` : '')
    + section(t(c.lang, 'lib.documents'), of('document'), 'mem.none') + section(t(c.lang, 'lib.facts'), of('fact'), 'mem.none') + section(t(c.lang, 'mem.observations'), of('observation'), 'mem.none'), 'memory');
}

// --- Settings ---------------------------------------------------------------------------------

export interface SettingsView {
  admin: boolean; mfaEnabled: boolean; mfaSecret?: string; warning: string | null; paused?: boolean; objectives?: { id: string; title: string; due_on: string; moves: { id: string; what: string; why: string | null; said: string | null; state: string }[] }[]; goals?: { id: string; kind: string; label: string; ok: boolean; offenders: string[] }[]; away?: { people: { id: string; name: string }[]; current: { who: string; until: Date | string } | null };
  members: { id: string; name: string; email: string; role: string; status: string; me: boolean }[];
  memoryAccess: string; margin: number | null; priceMove: number | null; languages: string[]; dailyLimit: number; models?: { names: string[]; current: string | null }; money?: { limit: number; spent: { amount: number | null; currency: string | null } }; computerMinutes: number; alertEmail?: string; spendCaps?: { action: number | null; day: number | null }; utcHours: number; fx?: { from: string; to: string; rate: number; as_of: string }[]; company?: { name: string; details: string; terms: string };
  connections: { id: string; provider: string; scopes: string[]; status: string }[]; flags: { flag: string; enabled: boolean }[]; at: Date | string;
  onboarding: { step: string; done: boolean }[]; stages: string[]; paymentsNeedCheck: boolean; sendingOn: boolean; allowance?: { kinds: string[]; limit: number; currency: string; daily: number }; bill?: { calls: number; minutes: number; amount: number | null; currency: string | null }; otherAdmins?: { id: string; name: string }[]; autopilotOn: boolean; autopilotKinds: { kind: string; decided: number; clean: number; state: string }[]; connectors: Connector[];
  mailboxes: { connection_id: string; auth: string; host: string; username: string; status: string; folders: string[]; sent_folders?: string[]; last_pull_at: Date | string | null; last_error: string | null }[];
  workplace: { connection_id: string; auth: string; username: string; status: string; canWrite: boolean; files: { id: string; name: string; kind: string }[]; calendars: { id: string; name: string }[]; last_sync_at: Date | string | null; last_error: string | null }[];
  picking?: { id: string; files: { id: string; name: string; folder: boolean }[]; calendars: { id: string; name: string }[]; suggested: string[] };
  profile?: { name: string; email: string; phone: string | null };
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

// What the business is connected to and how each is doing, near the top of Settings. A word and a symbol say the state, never colour alone.
const SYMBOL: Record<string, string> = { connected: '●', attention: '▲', off: '○', not_set_up: '◌' };
function connectorsHtml(c: Ctx, list: Connector[]): string {
  const need = list.filter((x) => x.state === 'attention').length;
  return `<section class="connectors" aria-labelledby="conn-h"><h2 id="conn-h">${esc(t(c.lang, 'conn.statusTitle'))}${need ? ` <span class="warn">${esc(t(c.lang, 'conn.attention', { n: String(need) }))}</span>` : ''}</h2><ul class="conn">`
    + list.map((x) => `<li class="conn-row s-${x.state}"><span class="conn-state"><span aria-hidden="true">${SYMBOL[x.state]}</span> ${esc(t(c.lang, `conn.state.${x.state}`))}</span><span class="conn-name"><strong>${x.href ? `<a href="${esc(x.href)}">${esc(t(c.lang, x.name))}</a>` : esc(t(c.lang, x.name))}</strong>${x.label ? ` · ${esc(x.label)}` : ''}</span>${x.detail ? `<span class="muted conn-detail">${esc(t(c.lang, x.detail.key, x.detail.params))}</span>` : ''}</li>`).join('') + '</ul></section>';
}

// --- User settings and Organisation settings (founder, 17 Nov 2026) --------------------------------------------------------------------------------------------------------
// The old Settings page is gone as a tab. What is about the person (their details, sign-in, language, time away, the platform and their helpers) is User settings, reached only from the
// account icon. What is about the whole business (connections, sending, limits, business details, goals, data) is a second tab of the Organisation page, for admins.
// Both are sorted under headers, with a search box that narrows them to what matches.
interface Section { group: string; id: string; title: string; html: string }
const GROUP_KEYS = ['profile', 'security', 'language', 'cover', 'platform', 'start', 'connect', 'rules', 'limits', 'business', 'goals', 'data', 'tools'];

function sectionsView(c: Ctx, sections: Section[], q: string, action: string): string {
  const L = (k: string) => esc(t(c.lang, k));
  const needle = q.trim().toLowerCase();
  const text = (s: Section) => `${s.title} ${t(c.lang, `set.g.${s.group}`)} ${s.html.replace(/<[^>]+>/g, ' ')}`.toLowerCase();
  const shown = needle ? sections.filter((s) => text(s).includes(needle)) : sections;
  const groups = GROUP_KEYS.filter((g) => shown.some((s) => s.group === g));
  const search = `<form method="get" action="${action}" class="settings-search" role="search"><label class="sr" for="setq">${L('set.search')}</label><input id="setq" type="search" name="q" value="${esc(q)}" maxlength="100" placeholder="${L('set.search')}"><button>${L('tools.go')}</button></form>`;
  const toc = groups.length > 1 && !needle ? `<nav class="settings-toc" aria-label="${L('set.jump')}">${groups.map((g) => `<a href="#g-${g}">${L(`set.g.${g}`)}</a>`).join('')}</nav>` : '';
  const body = groups.map((g) => `<section class="sgroup" id="g-${g}" aria-labelledby="g-${g}-h"><h2 id="g-${g}-h">${L(`set.g.${g}`)}</h2>`
    + shown.filter((s) => s.group === g).map((s, _i, all) => all.length === 1 && s.title === t(c.lang, `set.g.${g}`) ? `<div id="s-${s.id}">${s.html}</div>` : `<details class="fold" id="s-${s.id}"${needle ? ' open' : ''}><summary>${esc(s.title)}</summary>${s.html}</details>`).join('') + '</section>').join('');
  return search + toc + (body || `<p class="muted" role="status">${L('set.none')}</p>`);
}

const sel = (c: Ctx, name: string, value: string, opts: string[], key: (o: string) => string) =>
  `<select name="${name}">${opts.map((o) => `<option value="${o}"${o === value ? ' selected' : ''}>${esc(t(c.lang, key(o)))}</option>`).join('')}</select>`;

/** User settings: only what is about the person. Reached from the account icon; it is not a tab. */
export function userSettingsPage(c: Ctx, v: SettingsView, q = '', n?: Notice): string {
  const L = (k: string) => esc(t(c.lang, k));
  const mfa = v.mfaEnabled ? `<p>${L('mfa.on')}</p>`
    : v.mfaSecret
      ? `<p>${L('mfa.key')}</p><p><strong>${esc(v.mfaSecret)}</strong></p><form method="post" action="/settings/mfa/confirm">${field(c, 'mfa.code', '<input name="code" inputmode="numeric" autocomplete="one-time-code" required>')}<button class="primary">${L('mfa.confirm')}</button></form>`
      : `<p>${L('mfa.off')}</p>${btn(c, 'mfa.start', '/settings/mfa/start', 'primary')}`;
  const p = v.profile;
  const away = v.away && (v.away.current || v.away.people.length)
    ? (v.away.current
      ? `<p>${esc(t(c.lang, 'away.on', { who: v.away.current.who, when: when(c, v.away.current.until) }))}</p>${btn(c, 'away.end', '/settings/away/end', 'primary')}`
      : `<p class="muted">${L('away.intro')}</p><form method="post" action="/settings/away">${field(c, 'away.who', `<select name="to" required>${v.away.people.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>`)}${field(c, 'away.until', '<input name="until" type="date" required>')}<button class="primary">${L('away.set')}</button></form>`)
    : `<p class="muted">${L('away.nobody')}</p>`;
  const sections: Section[] = [
    ...(p ? [{ group: 'profile', id: 'details', title: t(c.lang, 'set.details'), html: `<form method="post" action="/settings/profile">${field(c, 'join.name', `<input name="name" value="${esc(p.name)}" required maxlength="120" autocomplete="name">`)}${field(c, 'set.phone', `<input name="phone" value="${esc(p.phone ?? '')}" maxlength="40" autocomplete="tel" inputmode="tel">`)}<p class="muted">${L('login.email')}: ${esc(p.email)}</p><button class="primary">${L('settings.save')}</button></form>` }] : []),
    { group: 'security', id: 'password', title: t(c.lang, 'set.password'), html: `<form method="post" action="/settings/password">${field(c, 'set.currentPw', '<input name="current" type="password" autocomplete="current-password" required>')}${field(c, 'signup.password', '<input name="next" type="password" autocomplete="new-password" minlength="10" required>')}<p class="muted">${L('set.passwordNote')}</p><button class="primary">${L('set.changePw')}</button></form>` },
    { group: 'security', id: 'mfa', title: t(c.lang, 'mfa.title'), html: mfa },
    { group: 'security', id: 'signout', title: t(c.lang, 'set.signout'), html: `<p class="muted">${L('set.signoutNote')}</p>${btn(c, 'set.signoutBtn', '/settings/signout-all', 'danger')}` },
    { group: 'language', id: 'lang', title: t(c.lang, 'set.myLanguage'), html: `<p class="muted">${L('set.myLanguageNote')}</p><p class="choices">${LANGS.map((l) => `<a class="btn" href="/settings?lang=${l}" lang="${l}"${l === c.lang ? ' aria-current="true"' : ''}>${esc(LANG_NAMES[l])}</a>`).join('')}</p>` },
    { group: 'cover', id: 'away', title: t(c.lang, 'away.title'), html: away },
    { group: 'platform', id: 'helpers', title: t(c.lang, 'tab.business'), html: `<p class="muted">${L('set.helpersNote')}</p><p><a class="btn" href="/business">${L('tab.business')}</a> <a class="btn" href="/artifacts">${L('art.title')}</a></p>` },
    ...(process.env.SUPPORT_EMAIL ? [{ group: 'platform', id: 'help', title: t(c.lang, 'tools.help'), html: `<p>${esc(t(c.lang, 'help.line', { email: process.env.SUPPORT_EMAIL }))}</p>` }] : []),
  ];
  return page(c, t(c.lang, 'set.userTitle'), `<h1>${L('set.userTitle')}</h1>${banner(n)}${sectionsView(c, sections, q, '/settings')}`, 'account');
}

/** Organisation settings: the whole business's settings, admins only, as the second tab of the Organisation page. */
export function orgSettingsPage(c: Ctx, v: SettingsView, q = '', n?: Notice): string {
  const L = (k: string) => esc(t(c.lang, k));
  const head = `${orgTabs(c, 'settings', true)}<h1>${L('org.settingsTitle')}</h1>${banner(n)}`;
  if (!v.admin) return page(c, t(c.lang, 'org.settingsTitle'), `${head}<p class="muted">${L('settings.adminOnly')}</p>`, 'organisation');
  const form = (action: string, body: string, key: string) => `<form method="post" action="${action}">${body}<button class="primary">${L(key)}</button></form>`;
  const onboarding = v.onboarding.some((o) => !o.done)
    ? `<ol class="list">${v.onboarding.map((o) => `<li>${L(`onb.${o.step}`)} · ${L(o.done ? 'onb.done' : 'onb.todo')}</li>`).join('')}</ol>` : '';
  const goals = ((v.goals ?? []).length ? `<ul class="list">${v.goals!.map((g) => `<li><strong>${esc(g.label)}</strong> <span class="tag${g.ok ? ' on' : ' paused'}">${esc(t(c.lang, g.ok ? 'goals.onTrack' : 'goals.off', { n: g.offenders.length }))}</span>${g.ok ? '' : `<br><span class="muted">${esc(g.offenders.slice(0, 5).join(', '))}</span>`} ${btn(c, 'goals.remove', `/settings/goals/${g.id}/remove`)}</li>`).join('')}</ul>` : `<p class="muted">${L('goals.none')}</p>`)
    + `<form method="post" action="/settings/goals/add">${field(c, 'goals.kind', sel(c, 'kind', 'reply_within_days', ['reply_within_days', 'quote_within_days', 'min_margin', 'collect_within_days'], (o) => `goals.kind.${o}`))}${field(c, 'goals.n', '<input name="n" type="number" min="0.1" step="any" required>')}<button class="primary">${L('goals.add')}</button></form>`;
  const objectives = ((v.objectives ?? []).length ? `<ul class="list">${v.objectives!.map((o) => `<li><strong>${esc(o.title)}</strong> <span class="muted">${esc(t(c.lang, 'objectives.by', { day: o.due_on }))}</span> ${btn(c, 'objectives.met', `/settings/objectives/${o.id}/met`)} ${btn(c, 'objectives.drop', `/settings/objectives/${o.id}/dropped`)}`
    + `<ul>${o.moves.map((m) => `<li>${esc(m.what)}${m.why ? ` <span class="muted">${esc(m.why)}</span>` : ''} <span class="tag${m.state === 'worked' ? ' on' : ' paused'}">${esc(t(c.lang, `objectives.state.${m.state}`))}</span>${m.said ? ` <span class="muted">${esc(m.said)}</span>` : m.state === 'waiting' ? '' : `<form method="post" action="/settings/moves/${m.id}/result">${field(c, 'objectives.said', '<input name="said" maxlength="500" required>')}${field(c, 'objectives.lesson', '<input name="lesson" maxlength="300">')}<button class="primary" name="result" value="worked">${L('objectives.worked')}</button> <button name="result" value="failed">${L('objectives.failed')}</button></form>`}</li>`).join('')}</ul></li>`).join('')}</ul>` : `<p class="muted">${L('objectives.none')}</p>`)
    + `<form method="post" action="/settings/objectives/add">${field(c, 'objectives.title', '<input name="title" maxlength="200" required>')}${field(c, 'objectives.due', '<input name="due" type="date" required>')}<button class="primary">${L('objectives.add')}</button></form>`;
  const others = v.connections.filter((x) => !['mailbox', 'google_workspace', 'microsoft_365'].includes(x.provider));
  const mail = `<p class="muted">${L('mail.intro')}</p><ul class="list">${v.mailboxes.length ? v.mailboxes.map((m) => `<li><strong>${esc(m.username)}</strong> · ${esc(m.host)} · ${L(`cstatus.${m.status}`)}`
    + `<br>${L('mail.folders')}: ${esc(m.folders.length ? m.folders.join(', ') : t(c.lang, 'mail.noFolders'))}`
    + `<br>${L('mail.lastPull')}: ${esc(m.last_pull_at ? when(c, m.last_pull_at) : t(c.lang, 'mail.never'))}`
    + (m.last_error ? `<br><span role="alert">${L('mail.error')}: ${esc(m.last_error)}</span>` : '')
    + (m.status === 'connected' ? btn(c, 'mail.loadFolders', `/settings/mailboxes/${m.connection_id}/folders/load`) + btn(c, 'mail.testMail', `/settings/mailboxes/${m.connection_id}/testmail`) + btn(c, 'mail.pull', `/settings/mailboxes/${m.connection_id}/pull`) + form(`/settings/mailboxes/${m.connection_id}/older`, field(c, 'mail.olderQ', '<input name="q" required maxlength="200">'), 'mail.older') + btn(c, 'conn.revoke', `/settings/connections/${m.connection_id}/revoke`, 'danger') : '')
    + (v.choosing?.id === m.connection_id ? form(`/settings/mailboxes/${m.connection_id}/folders/save`, v.choosing.folders.map((f) => `<p><label><input type="checkbox" name="folder" value="${esc(f)}"${m.folders.includes(f) ? ' checked' : ''}>${esc(f)}</label></p>`).join('')
      + `<p class="muted">${L('mail.sentFolders')}</p>` + v.choosing.folders.map((f) => `<p><label><input type="checkbox" name="sent" value="${esc(f)}"${m.sent_folders?.includes(f) ? ' checked' : ''}>${esc(f)}</label></p>`).join(''), 'mail.saveFolders') : '')
    + '</li>').join('') : `<li>${L('mail.none')}</li>`}</ul>`
    + `<h3>${L('mail.notice.title')}</h3><p>${L(v.mailboxes.length ? 'mail.notice.body' : 'mail.notice.none')}</p>`
    + (v.mailboxes.length ? `<ul class="list">${v.mailboxes.map((m) => `<li>${esc(m.username)}${m.status === 'connected' ? '' : ` · ${L(`cstatus.${m.status}`)}`}</li>`).join('')}</ul>` : '')
    + connectBox(c, v);
  const sites = `<p class="muted">${L('sites.intro')}</p><ul class="list">${v.sites.length ? v.sites.map((x) => `<li><strong>${esc(x.host)}</strong> · ${L('mail.lastPull')}: ${esc(x.last_read_at ? when(c, x.last_read_at) : t(c.lang, 'mail.never'))}`
    + (x.last_error ? `<br><span role="alert">${L('mail.error')}: ${esc(x.last_error)}</span>` : '') + btn(c, 'sites.remove', `/settings/sites/${x.id}/remove`) + '</li>').join('') : `<li class="muted">${L('sites.none')}</li>`}</ul>`
    + form('/settings/openweb', `<p><label><input type="checkbox" name="on" value="yes"${v.openWeb ? ' checked' : ''}>${L('sites.open')}</label></p>`, 'settings.save')
    + form('/settings/sites/add', field(c, 'sites.address', '<input name="host" required autocomplete="off" placeholder="prices.example.com">'), 'sites.add');
  const sections: Section[] = [
    ...(onboarding ? [{ group: 'start', id: 'start', title: t(c.lang, 'onb.title'), html: onboarding }] : []),
    { group: 'connect', id: 'status', title: t(c.lang, 'conn.statusTitle'), html: connectorsHtml(c, v.connectors) },
    ...(signInAllBox(c, v) ? [{ group: 'connect', id: 'signin-all', title: t(c.lang, 'connect.title'), html: signInAllBox(c, v).replace(/<h2>.*?<\/h2>/, '') }] : []),
    { group: 'connect', id: 'mail', title: t(c.lang, 'mail.title'), html: mail },
    { group: 'connect', id: 'files', title: t(c.lang, 'wp.title'), html: workplaceBox(c, v).replace(/<h2>.*?<\/h2>/, '') },
    { group: 'connect', id: 'other', title: t(c.lang, 'conn.title'), html: `<p class="muted">${L('conn.intro')}</p><ul class="list">${others.length ? others.map((x) => `<li>${esc(x.provider)} · ${L(`cstatus.${x.status}`)} · ${esc(x.scopes.join(', '))}${x.status === 'connected' ? btn(c, 'conn.revoke', `/settings/connections/${x.id}/revoke`, 'danger') : ''}</li>`).join('') : `<li>${L('conn.none')}</li>`}</ul>` },
    { group: 'connect', id: 'sites', title: t(c.lang, 'sites.title'), html: sites },
    { group: 'rules', id: 'sending', title: t(c.lang, 'sending.title'), html: `<p class="muted">${L('sending.hint')}</p>` + form('/settings/sending', `<p><label><input type="checkbox" name="on" value="1"${v.sendingOn ? ' checked' : ''}> ${L('sending.setting')}</label></p>`, 'settings.save') },
    { group: 'rules', id: 'autopilot', title: t(c.lang, 'autopilot.title'), html: `<p class="muted">${L('autopilot.hint')}</p>` + form('/settings/autopilot', `<p><label><input type="checkbox" name="on" value="1"${v.autopilotOn ? ' checked' : ''}> ${L('autopilot.setting')}</label></p>`, 'settings.save') + `<ul class="list">${v.autopilotKinds.map((k) => `<li>${esc(k.kind.replace('_', ' '))} · ${L('autopilot.state.' + k.state)} · ${k.clean}/${k.decided}${k.state === 'stopped' ? btn(c, 'autopilot.restore', '/settings/autopilot/kind', '', `<input type="hidden" name="kind" value="${esc(k.kind)}">`) : btn(c, 'autopilot.stop', '/settings/autopilot/kind', 'danger', `<input type="hidden" name="kind" value="${esc(k.kind)}"><input type="hidden" name="stop" value="1">`)}</li>`).join('')}</ul>` },
    { group: 'rules', id: 'allowance', title: t(c.lang, 'allowance.title'), html: `<p class="muted">${L('allowance.hint')}</p>` + form('/settings/allowance', GRANTABLE.map((k) => `<p><label><input type="checkbox" name="kind" value="${k}"${v.allowance?.kinds.includes(k) ? ' checked' : ''}> ${L(`room.kind.${k}`)}</label></p>`).join('') + `<p><label>${L('allowance.limit')} <input type="number" name="limit" min="0" step="any" value="${v.allowance?.limit ?? 0}"></label> <select name="currency" aria-label="${L('allowance.currency')}">${ALLOWANCE_CURRENCIES.map((k) => `<option${(v.allowance?.currency ?? 'MYR') === k ? ' selected' : ''}>${k}</option>`).join('')}</select></p><p><label>${L('allowance.daily')} <input type="number" name="daily" min="0" step="any" value="${v.allowance?.daily ?? 0}"></label></p>`, 'settings.save') + btn(c, 'allowance.routine', '/settings/allowance/routine', '', '') },
    { group: 'rules', id: 'payments', title: t(c.lang, 'pay.settingTitle'), html: form('/settings/payments', `<p><label><input type="checkbox" name="on" value="1"${v.paymentsNeedCheck ? ' checked' : ''}> ${L('pay.setting')}</label></p>`, 'settings.save') },
    { group: 'rules', id: 'margin', title: t(c.lang, 'margin.title'), html: `<p class="muted">${L('margin.intro')}</p>` + form('/settings/thresholds', field(c, 'margin.margin', `<input name="margin" type="number" step="any" min="0" value="${esc(percent(v.margin))}">`) + field(c, 'margin.move', `<input name="move" type="number" step="any" min="0" value="${esc(percent(v.priceMove))}">`), 'settings.save') },
    { group: 'rules', id: 'pause', title: t(c.lang, 'pause.title'), html: `<p class="muted">${L('pause.intro')}</p>${v.paused ? btn(c, 'pause.resume', '/settings/pause/off', 'primary') : btn(c, 'pause.now', '/settings/pause/on', 'danger')}` },
    ...(v.models?.names.length ? [{ group: 'limits', id: 'model', title: t(c.lang, 'model.title'), html: `<p class="muted">${L('model.intro')}</p>` + form('/settings/model', `<p><select name="model" aria-label="${L('model.title')}"><option value="">${L('model.default')}</option>${v.models.names.map((n) => `<option${v.models!.current === n ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></p>`, 'settings.save') }] : []),
    ...(v.money ? [{ group: 'limits', id: 'moneylimit', title: t(c.lang, 'money.limit.title'), html: `<p class="muted">${v.money.spent.amount === null ? L('money.limit.unknown') : esc(t(c.lang, 'money.limit.today', { amount: `${v.money.spent.amount}${v.money.spent.currency ? ' ' + v.money.spent.currency : ''}` }))}</p>` + form('/settings/money-limit', field(c, 'money.limit.label', `<input name="amount" type="number" min="0" step="any" value="${v.money.limit}">`), 'settings.save') }] : []),
    { group: 'limits', id: 'limit', title: t(c.lang, 'limit.title'), html: `<p class="muted">${L('limit.intro')}</p>` + form('/settings/limit', field(c, 'limit.label', `<input name="limit" type="number" min="0" step="1" value="${v.dailyLimit}">`), 'settings.save') + `<p class="muted">${L('limit.computerIntro')}</p>` + form('/settings/computer-limit', field(c, 'limit.computerLabel', `<input name="minutes" type="number" min="0" step="1" value="${v.computerMinutes}">`), 'settings.save') + (v.spendCaps ? `<p class="muted">${L('spend.intro')}</p>` + form('/settings/spend-caps', field(c, 'spend.action', `<input name="action" type="number" min="0" step="any" value="${v.spendCaps.action ?? ''}">`) + field(c, 'spend.day', `<input name="day" type="number" min="0" step="any" value="${v.spendCaps.day ?? ''}">`), 'settings.save') : '') + `<p class="muted">${L('alert.intro')}</p>` + form('/settings/alert-email', field(c, 'alert.label', `<input name="email" type="email" value="${esc(v.alertEmail ?? '')}">`), 'settings.save') },
    { group: 'limits', id: 'tz', title: t(c.lang, 'tz.title'), html: `<p class="muted">${L('tz.intro')}</p>` + form('/settings/timezone', field(c, 'tz.label', `<input name="hours" type="number" min="-12" max="14" step="0.25" value="${v.utcHours}">`), 'settings.save') },
    { group: 'business', id: 'company', title: t(c.lang, 'company.title'), html: `<p class="muted">${L('company.intro')}</p>` + form('/settings/company', field(c, 'company.name', `<input name="name" maxlength="120" value="${esc(v.company?.name ?? '')}">`) + field(c, 'company.details', `<textarea name="details" rows="4" maxlength="1000">${esc(v.company?.details ?? '')}</textarea>`) + field(c, 'company.terms', `<textarea name="terms" rows="4" maxlength="2000">${esc(v.company?.terms ?? '')}</textarea>`), 'settings.save') },
    { group: 'business', id: 'fx', title: t(c.lang, 'fx.title'), html: `<p class="muted">${L('fx.intro')}</p>${(v.fx ?? []).length ? `<ul class="list">${v.fx!.map((r) => `<li>1 ${esc(r.from)} = ${esc(r.rate)} ${esc(r.to)} <span class="muted">${esc(t(c.lang, 'fx.asOf', { date: r.as_of }))}</span></li>`).join('')}</ul>` : `<p class="muted">${L('fx.none')}</p>`}` + form('/settings/fx', field(c, 'fx.from', '<input name="from" maxlength="3" size="4" required>') + field(c, 'fx.to', '<input name="to" maxlength="3" size="4" required>') + field(c, 'fx.rate', '<input name="rate" type="number" step="any" min="0" required>'), 'settings.save') },
    { group: 'business', id: 'stages', title: t(c.lang, 'stages.title'), html: `<p class="muted">${L('stages.intro')}</p>` + form('/settings/stages', field(c, 'stages.label', `<textarea name="stages" rows="8" required>${esc(v.stages.join('\n'))}</textarea>`), 'settings.save') },
    { group: 'business', id: 'languages', title: t(c.lang, 'lang.title'), html: `<p class="muted">${L('lang.intro')}</p>` + form('/settings/languages', ['en', 'ms', 'zh'].map((l) => `<p><label><input type="checkbox" name="lang" value="${l}"${v.languages.includes(l) ? ' checked' : ''}>${L(`lang.${l}`)}</label></p>`).join(''), 'settings.save') },
    { group: 'goals', id: 'goals', title: t(c.lang, 'goals.title'), html: `<p class="muted">${L('goals.intro')}</p>${goals}` },
    { group: 'goals', id: 'objectives', title: t(c.lang, 'objectives.heading'), html: `<p class="muted">${L('objectives.intro')}</p>${objectives}` },
    { group: 'data', id: 'import', title: t(c.lang, 'import.title'), html: `<p class="muted">${L('import.intro')}</p><form method="post" action="/settings/import">` + field(c, 'import.kind', sel(c, 'kind', 'clients', ['clients', 'prices'], (o) => `import.${o}`)) + field(c, 'import.paste', '<textarea name="text" rows="6" required></textarea>') + `<p class="muted">${L('import.headings')}</p><button class="primary">${L('import.go')}</button></form>` },
    { group: 'data', id: 'export', title: t(c.lang, 'export.title'), html: `<p class="muted">${L('export.intro')}</p>${form('/settings/export', '', 'export.button')}` },
    { group: 'data', id: 'businesses', title: t(c.lang, 'own.title'), html: `<p class="muted">${L('own.newNote')}</p><p><a class="btn" href="/businesses">${L('own.title')}</a></p>` },
    ...(v.bill ? [{ group: 'limits', id: 'bill', title: t(c.lang, 'bill.title'), html: `<p class="muted">${L('bill.intro')}</p><p>${esc(t(c.lang, 'bill.used', { calls: String(v.bill.calls), minutes: String(v.bill.minutes) }))}${v.bill.amount === null ? ` <span class="muted">${L('bill.noPrice')}</span>` : ` <strong>${esc(String(v.bill.amount))} ${esc(v.bill.currency ?? '')}</strong>`}</p>` }] : []),
    { group: 'data', id: 'restore', title: t(c.lang, 'restore.title'), html: `<p class="muted">${L('restore.intro')}</p>` + form('/settings/restore', field(c, 'restore.paste', '<textarea name="export" rows="4" required></textarea>'), 'restore.go') },
    ...((v.otherAdmins ?? []).length ? [{ group: 'data', id: 'handover', title: t(c.lang, 'handover.title'), html: `<p class="muted">${L('handover.intro')}</p>` + form('/settings/handover', field(c, 'handover.to', `<select name="to">${v.otherAdmins!.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select>`), 'handover.go') }] : []),
    { group: 'data', id: 'seed', title: t(c.lang, 'seed.title'), html: `<p class="muted">${L('seed.intro')}</p><p><a class="btn" href="/settings/seed.json">${L('seed.download')}</a></p>` + form('/settings/seed', field(c, 'seed.paste', '<textarea name="seed" rows="6" required></textarea>'), 'seed.load') },
    { group: 'tools', id: 'tools', title: t(c.lang, 'set.g.tools'), html: `<p><a class="btn" href="/settings/activity">${L('activity.link')}</a> <a class="btn" href="/settings/money">${L('money.title')}</a> <a class="btn" href="/settings/portals">${L('portals.link')}</a> <a class="btn" href="/memory?view=browse">${L('filing.link')}</a></p>` },
  ];
  return page(c, t(c.lang, 'org.settingsTitle'), `${head}${sectionsView(c, sections, q, '/organisation/settings')}`, 'organisation');
}

export const inviteDonePage = (c: Ctx, email: string, link: string, emailed = false) => page(c, t(c.lang, 'tab.settings'),
  `<h1>${esc(t(c.lang, 'members.invited'))}</h1><p>${esc(t(c.lang, 'members.inviteCode', { email }))}</p><p><a href="${esc(link)}">${esc(link)}</a></p>${emailed ? `<p role="status">${esc(t(c.lang, 'members.emailed', { email }))}</p>` : ''}<p class="muted">${esc(t(c.lang, 'members.inviteHint'))}</p><p><a href="/organisation">${esc(t(c.lang, 'settings.back'))}</a></p>`, 'settings');
