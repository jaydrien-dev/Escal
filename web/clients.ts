import { createHash } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { flowOf } from './flow.ts';
import { t } from './i18n.ts';
import { icon } from './icons.ts';
import { esc, type Ctx } from './pages.ts';
import { richText } from './rich.ts';
import { MIC } from './room.ts';

// The Clients screen (founder, 24 Nov 2026): the six helpers across the whole screen, still when idle and pulsing when working, and under them a log of what is happening. No chat window. To talk to a helper
// you click its card (Shift-click for several) and a bar opens at the bottom with a box and a microphone. Everything shown is read from records; the words all come from the server (data-*), so the script has no language in it.
export const TEAM = ['sales', 'admin', 'secretary', 'marketing', 'research', 'accounting'] as const;
const name = (c: Ctx, k: string) => t(c.lang, `helper.name.${k}`);

// A diagram a helper made is linked in its message as [label](/artifacts/<id>) (svg, png, jpeg): shown in place as well as linked.
const pic = (text: string) => [...text.matchAll(/\/artifacts\/([0-9a-f-]{36})\)\s*\(([^)]*)\)/g)].map((m) => { const f = ['svg', 'png', 'jpeg'].find((x) => m[2].includes(x)); return f ? `<a href="/artifacts/${m[1]}"><img class="biz-diagram" src="/artifacts/${m[1]}/file/${f}" alt=""></a>` : ''; }).join('');
function bubble(c: Ctx, base: string, m: { role: string; agent: string | null; content: string; created_at: Date | string }): string {
  const you = m.role === 'user', who = you ? t(c.lang, 'cl.you') : name(c, m.agent ?? 'admin');
  return `<li class="msg${you ? ' you' : ''}"><div class="who"><strong>${esc(who)}</strong> <time>${esc(new Date(m.created_at).toISOString().slice(11, 16))}</time></div>${you ? `<p class="msg-text">${esc(m.content)}</p>` : richText(m.content, `${base}/send`, t(c.lang, 'bz.chat.send')) + pic(m.content)}</li>`;
}

export interface TeamData { states: Record<string, { state: 'idle' | 'working'; caption: string }>; log: string }

/** What each helper is doing now, and the latest lines of what has happened, for one chat (a client's, or the team's own). */
export async function teamData(a: Actor, c: Ctx, threadId: string): Promise<TeamData> {
  const flow = await flowOf(a, threadId);
  const states: TeamData['states'] = {};
  for (const k of TEAM) {
    const x = flow.actors[k] ?? flow.actors[k === 'admin' ? 'strategy' : k];
    states[k] = x && x.kind !== 'idle' && x.kind !== 'done' ? { state: 'working', caption: x.detail ? `${t(c.lang, `cl.${x.kind}`)}: ${x.detail.slice(0, 60)}` : t(c.lang, `cl.${x.kind}`) } : { state: 'idle', caption: t(c.lang, 'cl.idle') };
  }
  const msgs = (await a.dal.find<{ seq: number | string; role: string; agent: string | null; content: string; label: string | null; created_at: Date | string }>('chat_messages', { thread_id: threadId }))
    .filter((m) => m.label !== 'state').sort((x, y) => Number(y.seq) - Number(x.seq)).slice(0, 30);
  const base = `/chat/t/${threadId}`;
  // The feed is a chat: a helper's words carry tables, lists, step diagrams, choices (polls) and a made diagram drawn in place (web/rich.ts); events are small grey lines. Oldest first, so the newest is at the bottom.
  const rows = [
    ...msgs.map((m) => ({ at: +new Date(m.created_at), html: bubble(c, base, m) })),
    ...flow.events.filter((e) => e.kind !== 'idle').map((e) => ({ at: +new Date(e.at), html: `<li class="ev muted"><time>${esc(new Date(e.at).toISOString().slice(11, 16))}</time> ${e.agent ? `<strong>${esc(name(c, e.agent))}</strong> ` : ''}${esc(e.kind === 'stage' ? t(c.lang, 'cl.stage', { stage: e.detail }) : t(c.lang, `cl.${e.kind}`) + (e.detail ? `: ${e.detail.slice(0, 80)}` : ''))}</li>` })),
  ].sort((x, y) => x.at - y.at).slice(-40);
  const log = rows.map((r) => r.html).join('') || `<li class="muted">${esc(t(c.lang, 'cl.empty'))}</li>`;
  return { states, log };
}

export function teamBoard(c: Ctx, base: string, d: TeamData, voice: boolean, prefill = '', only: readonly string[] = TEAM): string {
  // A suggestion link (?say=) opens the bar to the Admin with the request typed in; nothing is sent until the person presses Send.
  const card = (k: string) => `<button type="button" class="cl-agent" title="${esc(name(c, k))}" aria-label="${esc(name(c, k))}" data-agent="${k}" data-name="${esc(name(c, k))}" data-state="${d.states[k].state}" aria-pressed="${prefill && k === 'admin' ? 'true' : 'false'}"><span class="avatar a-${k}" aria-hidden="true">${icon(k)}</span><span class="cl-name">${esc(name(c, k))}</span><span class="cl-does">${esc(t(c.lang, `home.does.${k}`))}</span><span class="cl-cap">${esc(d.states[k].caption)}</span></button>`;
  const D = ['rec', 'busy', 'fail', 'denied', 'novoice'] as const, keys: Record<(typeof D)[number], string> = { rec: 'chat.voiceRec', busy: 'chat.voiceBusy', fail: 'chat.voiceFail', denied: 'chat.voiceDenied', novoice: 'chat.micSoon' };
  const data = D.map((x) => `data-${x}="${esc(t(c.lang, keys[x]))}"`).join(' ');
  return `<div class="cl-agents" role="group" aria-label="${esc(t(c.lang, 'cl.team'))}">${TEAM.filter((k) => only.includes(k)).map(card).join('')}</div>`
    + `<section class="cl-logbox" aria-labelledby="cl-log-h"><h2 id="cl-log-h">${esc(t(c.lang, 'cl.log'))}</h2><ul class="cl-log" aria-live="polite">${d.log}</ul></section>`
    + `<form class="cl-bar" method="post" action="${esc(base)}/talk"${prefill ? '' : ' hidden'} ${data}><p class="cl-to"><span>${esc(t(c.lang, 'cl.to'))}</span> <strong class="cl-who">${prefill ? esc(name(c, 'admin')) : ''}</strong> <button type="button" class="quiet cl-clear">${esc(t(c.lang, 'cl.clear'))}</button></p><span class="cl-picked">${prefill ? '<input type="hidden" name="agent" value="admin">' : ''}</span>`
    + `<div class="cl-row"><label class="sr" for="cl-text">${esc(t(c.lang, 'chat.message'))}</label><textarea id="cl-text" name="text" rows="2" maxlength="4000" required placeholder="${esc(t(c.lang, 'cl.placeholder'))}">${esc(prefill)}</textarea>`
    + `<button type="button" class="iconbtn cl-mic" aria-pressed="false" title="${esc(t(c.lang, voice ? 'chat.mic' : 'chat.micSoon'))}" aria-label="${esc(t(c.lang, voice ? 'chat.mic' : 'chat.micSoon'))}"${voice ? '' : ' disabled aria-disabled="true"'}>${icon('mic')}</button>`
    + `<button class="primary">${icon('send')}<span>${esc(t(c.lang, 'chat.send'))}</span></button></div><p class="muted cl-note" role="status" aria-live="polite"></p></form>`;
}

export const TEAM_SCRIPT = `${MIC}(()=>{
const R=document.querySelector('.cl-main');if(!R)return;
const bar=R.querySelector('.cl-bar'),ta=bar.querySelector('textarea'),who=bar.querySelector('.cl-who'),picked=bar.querySelector('.cl-picked'),note=bar.querySelector('.cl-note');
const cards=[...R.querySelectorAll('.cl-agent')],on=c=>c.getAttribute('aria-pressed')==='true';
function sync(){const s=cards.filter(on);bar.hidden=!s.length;who.textContent=s.map(c=>c.dataset.name).join(', ');picked.innerHTML='';s.forEach(c=>{const i=document.createElement('input');i.type='hidden';i.name='agent';i.value=c.dataset.agent;picked.appendChild(i)});if(s.length)ta.focus()}
cards.forEach(c=>c.addEventListener('click',e=>{const was=on(c),only=cards.filter(on).length===1;if(!e.shiftKey)cards.forEach(x=>x.setAttribute('aria-pressed','false'));c.setAttribute('aria-pressed',String(e.shiftKey?!was:!(was&&only)));sync()}));
bar.querySelector('.cl-clear').addEventListener('click',()=>{cards.forEach(x=>x.setAttribute('aria-pressed','false'));sync()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!bar.hidden){cards.forEach(x=>x.setAttribute('aria-pressed','false'));sync()}});
ta.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(ta.value.trim())bar.requestSubmit()}});
mic(bar.querySelector('.cl-mic'),ta,m=>{note.textContent=m||''},bar.dataset);
const lg=R.querySelector('.cl-log');if(lg)lg.scrollTop=lg.scrollHeight;const url=R.dataset.flow;if(url)setInterval(async()=>{if(document.hidden)return;try{const d=await(await fetch(url,{credentials:'same-origin'})).json();cards.forEach(c=>{const s=d.states[c.dataset.agent];if(s){c.dataset.state=s.state;c.querySelector('.cl-cap').textContent=s.caption}});const l=R.querySelector('.cl-log');if(l&&!l.contains(document.activeElement)&&!l.querySelector('input:checked')&&l.innerHTML!==d.log){const b=l.scrollHeight-l.scrollTop-l.clientHeight<80;l.innerHTML=d.log;if(b)l.scrollTop=l.scrollHeight}}catch{}},4000);
})();`;
export const TEAM_CSP_HASH = `'sha256-${createHash('sha256').update(TEAM_SCRIPT).digest('base64')}'`;
