import { createHash } from 'node:crypto';
import { GRANTABLE } from '../chat/briefing.ts';
import { esc, type Ctx } from './pages.ts';
import { icon } from './icons.ts';
import { t } from './i18n.ts';

// The briefing room (founder, 21 Nov 2026): a full-screen overlay on a client's workspace. The six helpers are six big circles; a helper with a question pulses and the owner taps it to let it ask;
// a helper that is clear glows green; when all are clear the owner ticks what the team may do by itself and ends the briefing. The right side is not a chat box: it is a microphone button and a
// "type" button. All the words come from data-* attributes, so the script has no language in it. Without the script the Call a briefing button does nothing.
const HELPERS = ['sales', 'research', 'admin', 'secretary', 'marketing', 'accounting'] as const;

/** The microphone: records, sends the sound to /chat/transcribe and puts the words into the box for the person to read before sending. Shared by the room and the workspace home. */
export const MIC = `function mic(btn,ta,say,D){let rec=null;btn.addEventListener('click',async()=>{if(rec&&rec.state==='recording'){rec.stop();return}if(btn.disabled||!navigator.mediaDevices||!window.MediaRecorder){say(D.novoice);return}try{const s=await navigator.mediaDevices.getUserMedia({audio:true});rec=new MediaRecorder(s);const ch=[];rec.ondataavailable=e=>ch.push(e.data);rec.onstop=async()=>{s.getTracks().forEach(x=>x.stop());btn.setAttribute('aria-pressed','false');say(D.busy);try{const b=new Blob(ch,{type:rec.mimeType||'audio/webm'});const r=await fetch('/chat/transcribe',{method:'POST',credentials:'same-origin',headers:{'content-type':b.type},body:b});const d=await r.json();if(d.text){ta.hidden=false;ta.value=(ta.value?ta.value+' ':'')+d.text;say('')}else say(d.error||D.fail)}catch{say(D.fail)}};rec.start();btn.setAttribute('aria-pressed','true');say(D.rec)}catch{say(D.denied)}})}`;

export const ROOM_SCRIPT = `${MIC}(()=>{
const R=document.querySelector('.room');if(!R)return;
const $=(s,r)=>(r||R).querySelector(s),$$=(s,r)=>[...(r||R).querySelectorAll(s)],D=R.dataset,base=D.base;
const post=(p,o)=>fetch(base+'/room/'+p,{method:'POST',credentials:'same-origin',body:o instanceof URLSearchParams?o:new URLSearchParams(o||{})}).then(r=>r.json());
let st=null,pick=null,timer=0,rec=null,granted=false;
const say=m=>{$('.room-note').textContent=m||''};
const show=(sel,on)=>{$(sel).hidden=!on};
function draw(s){
if(!s)return;
if(s.error){say(s.error);return}
st=s;say('');
show('.room-start',!s.open);show('.room-live',s.open);
$('.room-goal').textContent=s.goal||'';
s.agents.forEach(a=>{const b=$('.room-agent[data-agent='+a.agent+']');b.dataset.state=a.state;$('.room-cap',b).textContent=D[a.state]});
if(pick){const a=s.agents.find(x=>x.agent===pick);if(!a||a.state==='working')pick=null}
const ask=s.agents.find(a=>a.agent===pick);
show('.room-ask',!!ask);if(ask){$('.room-who').textContent=ask.name;$('.room-q').textContent=ask.state==='asking'?ask.question:D.tellhint;$('.room-answer .primary').textContent=ask.state==='asking'?D.answerlbl:D.briefone}
if(s.ready&&!granted){granted=true;const g=s.grant,f=$('.room-end'),det=$('.room-perm');if(g){$$('input[name=allow]',f).forEach(i=>{i.checked=g.allow.includes(i.value)});f.elements.limit.value=g.limit;f.elements.days.value=g.days;det.open=false;show('.room-same',true)}else{det.open=true;show('.room-same',false)}}
show('.room-answer',!!ask);show('.room-wait',s.open&&!ask&&!s.ready);$('.room-wait').textContent=s.agents.some(a=>a.state==='asking')?D.tap:D.wait;show('.room-allclear',s.ready);show('.room-end',s.ready);
}
function poll(){clearTimeout(timer);if(R.hidden)return;fetch(base+'/room/state',{credentials:'same-origin'}).then(r=>r.json()).then(draw).catch(()=>{}).finally(()=>{timer=setTimeout(poll,1500)})}
const open=()=>{R.hidden=false;document.body.style.overflow='hidden';poll()},shut=()=>{R.hidden=true;document.body.style.overflow='';clearTimeout(timer)};
$$('.room-agent').forEach(b=>b.addEventListener('click',()=>{const a=st&&st.agents.find(x=>x.agent===b.dataset.agent);if(a&&a.state!=='working'){pick=a.agent;draw(st)}}));
document.addEventListener('click',e=>{const o=e.target.closest('[data-room]');if(!o)return;if(o.dataset.room==='open')open();if(o.dataset.room==='close')shut()});
function wire(form,send){
const ta=$('textarea',form),mic_=$('.room-mic',form);
$('.room-type',form).addEventListener('click',()=>{ta.hidden=false;ta.focus()});
mic(mic_,ta,say,D);
form.addEventListener('submit',e=>{e.preventDefault();const v=ta.value.trim();ta.value='';ta.hidden=true;send(v)});
}
wire($('.room-start'),v=>post('start',{text:v}).then(draw));
wire($('.room-answer'),v=>{if(pick&&v)post('answer',{agent:pick,text:v}).then(s=>{pick=null;draw(s)})});
$('.room-end').addEventListener('submit',e=>{e.preventDefault();post('end',new URLSearchParams(new FormData(e.target))).then(r=>{if(r.ok){shut();location.reload()}else draw(r)})});
if(D.open==='1')open();
})()`;

/** The big box on the workspace home: only the microphone needs a script. */
export const HOME_SCRIPT = `${MIC}(()=>{const f=document.querySelector('form.briefstart');if(!f)return;const D=f.dataset,ta=f.querySelector('textarea'),n=f.querySelector('.voice-note');mic(f.querySelector('.room-mic'),ta,m=>{n.textContent=m||''},D)})()`;
export const HOME_CSP_HASH = `'sha256-${createHash('sha256').update(HOME_SCRIPT).digest('base64')}'`;

export const ROOM_CSP_HASH = `'sha256-${createHash('sha256').update(ROOM_SCRIPT).digest('base64')}'`;

/** The overlay itself, hidden until Call a briefing is pressed (or open at once when a briefing is already running). */
export function roomPanel(c: Ctx, base: string, o: { voice: boolean; open: boolean }): string {
  const L = (k: string) => esc(t(c.lang, k));
  const attrs = `data-tap="${L('room.tap')}" data-wait="${L('room.wait')}" data-tellhint="${L('room.tellHint')}" data-answerlbl="${L('room.answer')}" data-briefone="${L('room.briefSend')}" ` + ['working', 'asking', 'clear', 'failed'].map((s) => `data-${s}="${L(`room.state.${s}`)}"`).join(' ')
    + ` data-rec="${L('chat.voiceRec')}" data-busy="${L('chat.voiceBusy')}" data-fail="${L('chat.voiceFail')}" data-denied="${L('chat.voiceDenied')}" data-novoice="${L('chat.micSoon')}"`;
  const input = (cls: string, send: string) => `<form class="${cls}"><textarea name="text" rows="3" maxlength="1000" hidden aria-label="${L('room.typeLabel')}"></textarea>`
    + `<div class="room-inputs"><button type="button" class="room-mic"${o.voice ? '' : ' disabled aria-disabled="true"'} aria-pressed="false" title="${L('room.say')}" aria-label="${L('room.say')}">${icon('mic')}<span>${L('room.say')}</span></button>`
    + `<button type="button" class="room-type">${L('room.type')}</button><button class="primary">${L(send)}</button></div></form>`;
  const kinds = GRANTABLE.map((k) => `<label class="room-kind"><input type="checkbox" name="allow" value="${k}"> ${L(`room.kind.${k}`)}</label>`).join('');
  return `<div class="room" hidden data-base="${esc(base)}" data-open="${o.open ? '1' : '0'}" ${attrs} role="dialog" aria-modal="true" aria-label="${L('room.title')}">`
    + `<header class="room-head"><h2>${L('room.title')}</h2><p class="room-goal muted"></p><button type="button" class="room-hide" data-room="close">${L('room.hide')}</button>`
    + `<form method="post" action="${esc(base)}/endbrief" class="inline"><button class="danger">${L('briefing.stop')}</button></form></header>`
    + `<div class="room-body"><ul class="room-agents">${HELPERS.map((k) => `<li><button type="button" class="room-agent" data-agent="${k}" data-state="working"><span class="avatar a-${k}" aria-hidden="true">${icon(k)}</span><strong>${L(`helper.name.${k}`)}</strong><span class="room-cap muted"></span></button></li>`).join('')}</ul>`
    + `<aside class="room-side"><p class="room-note muted" role="status" aria-live="polite"></p>`
    + `<div class="room-start"><p>${L('room.startHint')}</p>${input('room-start', 'room.begin').replace('<form class="room-start">', '<form class="room-start-form">')}</div>`
    + `<div class="room-live" hidden><p class="room-wait muted" hidden>${L('room.wait')}</p><div class="room-ask" hidden><p class="room-who"></p><p class="room-q"></p></div>${input('room-answer', 'room.answer')}`
    + `<p class="room-allclear" hidden>${L('room.allClear')}</p>`
    + `<form class="room-end" hidden><p class="room-same muted" hidden>${L('room.same')}</p><details class="room-perm"><summary>${L('room.change')}</summary><p>${L('room.grant')}</p>${kinds}<label>${L('room.limit')} <input type="number" name="limit" min="0" step="any" value="0"></label><label>${L('room.days')} <input type="number" name="days" min="1" max="365" value="7"></label></details><button class="primary">${L('room.end')}</button></form></div></aside></div></div>`;
}
