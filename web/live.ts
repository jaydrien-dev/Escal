import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { onWrite } from '../tenancy/dal.ts';

// Live updates (founder, 11 Nov 2026: "very reactive and responsive"). Anything that changes a record, a message from another person, a helper that
// finishes a job, a mail that arrives, a card that appears, tells the open pages of that organisation to look again. The message carries only topic
// names, never data: the page fetches itself as the signed-in person, so what they see is still decided by the normal permission checks.
//
// Two small pieces: the server side here (a tenant's open connections and a coalescing push), and one script (allowed by its hash, like the others)
// that swaps the changed zones of the page in place without a reload, and sends a chat message without one, with the person's own words on screen at once.
// Without the script every page still works as it always did, with plain forms and reloads.

const TOPICS: Record<string, string[]> = {
  agent_outputs: ['mybusiness'],
  chat_messages: ['chat'], chat_threads: ['chat'], chat_summaries: ['chat'], agent_tasks: ['chat', 'helpers'], quotes: ['chat'], session_jobs: ['chat'], client_payments: ['chat'],
  counterparties: ['chat', 'inbox'], approvals: ['inbox', 'chat'], inbox_items: ['inbox'], meeting_actions: ['inbox'], loop_alerts: ['inbox'], supplier_orders: ['inbox', 'chat'], repeat_rules: ['chat'], form_requests: ['inbox', 'chat'], local_jobs: ['computer'], briefing_items: ['chat'], snoozes: ['inbox'], portal_runs: ['inbox', 'chat'], workflow_tasks: ['inbox'], memory_items: ['inbox', 'memory'],
};

interface Sub { res: ServerResponse; tenant: string; profile: string }
const subs = new Set<Sub>();
const pending = new Map<string, Set<string>>();
let timer: NodeJS.Timeout | undefined;
const MAX_PER_PROFILE = 12;

function flush() {
  timer = undefined;
  for (const [tenant, topics] of pending) {
    const data = JSON.stringify([...topics]);
    for (const s of subs) if (s.tenant === tenant) { try { s.res.write(`event: change\ndata: ${data}\n\n`); } catch { subs.delete(s); } }
  }
  pending.clear();
}
// Told by the data layer after every write. Changes within 120 ms are one push.
let stop: (() => void) | undefined;
export function startLive(): void {
  if (stop) return;
  stop = onWrite((tenant, table) => {
    const t = TOPICS[table];
    if (!t || ![...subs].some((s) => s.tenant === tenant)) return;
    const set = pending.get(tenant) ?? new Set<string>();
    t.forEach((x) => set.add(x));
    pending.set(tenant, set);
    timer ??= setTimeout(flush, 120);
  });
}
export function stopLive(): void { stop?.(); stop = undefined; for (const s of subs) { try { s.res.end(); } catch { /* closed already */ } } subs.clear(); if (timer) clearTimeout(timer); timer = undefined; pending.clear(); }

// One open connection for a signed-in person. A person's twelfth tab replaces their oldest.
export function connect(res: ServerResponse, tenant: string, profile: string, onClose: (f: () => void) => void): void {
  const mine = [...subs].filter((s) => s.profile === profile);
  if (mine.length >= MAX_PER_PROFILE) { try { mine[0].res.end(); } catch { /* closed already */ } subs.delete(mine[0]); }
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no', 'x-content-type-options': 'nosniff' });
  res.write('retry: 2500\n\n');
  const sub = { res, tenant, profile };
  subs.add(sub);
  const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closing */ } }, 20_000);
  beat.unref();
  onClose(() => { clearInterval(beat); subs.delete(sub); });
}
export const liveConnections = () => subs.size;

// --- the page script ---------------------------------------------------------------------------------------------------------------------------------
export const PUSH_SCRIPT = `(()=>{
if(!window.EventSource||!window.fetch||!window.DOMParser)return;
const zones=()=>[...document.querySelectorAll('[data-live-zone]')];
if(!zones().length)return;
document.addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey||e.altKey)return;const t=e.target;if(t&&(/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)||t.isContentEditable))return;const d=e.key==='j'?1:e.key==='k'?-1:0;if(!d)return;const cards=[...document.querySelectorAll('[data-live-zone="inbox"] article.card')];if(!cards.length)return;const i=cards.indexOf(document.activeElement&&document.activeElement.closest('article.card'));const n=cards[Math.max(0,Math.min(cards.length-1,i+d))];const b=n.querySelector('button.primary,button,a');if(b){b.focus();n.scrollIntoView({block:'nearest'})}});
const topicsOf=z=>(z.dataset.liveTopics||z.dataset.liveZone).split(',');
const dirty=z=>{const a=document.activeElement;return !!(a&&z.contains(a)&&(a.tagName==='TEXTAREA'||(a.tagName==='INPUT'&&!['hidden','file','checkbox','radio','submit'].includes(a.type)))&&a.value)||!!z.querySelector('input[type=checkbox]:checked,details.keep[open]')};
const scroller=()=>document.querySelector('.chat-scroll');
const near=s=>!s||s.scrollHeight-s.scrollTop-s.clientHeight<140;
function swapIn(doc){
const s=scroller(),stick=near(s);
let changed=false;
for(const z of zones()){
const n=doc.querySelector('[data-live-zone="'+z.dataset.liveZone+'"]');
if(!n||n.innerHTML===z.innerHTML||dirty(z))continue;
z.innerHTML=n.innerHTML;changed=true;
}
if(doc.title&&doc.title!==document.title)document.title=doc.title;
if(changed&&stick&&s)s.scrollTop=s.scrollHeight;
}
let busy=false,again=false,timer;
async function refresh(){
if(busy){again=true;return}
busy=true;
try{
const r=await fetch(location.pathname+location.search,{credentials:'same-origin',headers:{'x-live':'1'}});
if(r.redirected&&/\\/login/.test(r.url)){location.reload();return}
if(r.ok)swapIn(new DOMParser().parseFromString(await r.text(),'text/html'));
}catch{}finally{busy=false;if(again){again=false;refresh()}}
}
const later=()=>{clearTimeout(timer);timer=setTimeout(refresh,150)};
const es=new EventSource('/events');
es.addEventListener('change',e=>{let t=[];try{t=JSON.parse(e.data)}catch{}if(zones().some(z=>topicsOf(z).some(x=>t.includes(x))))later()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)later()});
window.addEventListener('pageshow',e=>{if(e.persisted)later()});
const f=document.querySelector('form.composer');
if(f&&window.FormData){
f.addEventListener('submit',async e=>{
const ta=f.querySelector('textarea'),file=f.querySelector('input[type=file]'),name=f.querySelector('.filename');
const text=ta.value.trim();
if(!text&&!file.files.length)return;
e.preventDefault();
const fd=new FormData(f),list=document.querySelector('.chat-inner .bubbles'),s=scroller();
let mine,wait;
if(list&&text){
mine=document.createElement('li');mine.className='b user';
const b=document.createElement('div');b.className='bubble';const p=document.createElement('p');p.className='msg-text';p.textContent=text;b.appendChild(p);mine.appendChild(b);
wait=document.createElement('li');wait.className='b agent typing';wait.setAttribute('aria-live','polite');
const w=document.createElement('div');w.className='bubble';w.textContent=f.dataset.typing||'...';wait.appendChild(w);
list.appendChild(mine);list.appendChild(wait);
}
ta.value='';ta.style.height='auto';if(name)name.textContent='';file.value='';
if(s)s.scrollTop=s.scrollHeight;
f.classList.add('sending');
try{
const r=await fetch(f.action,{method:'POST',body:fd,credentials:'same-origin',headers:{'x-live':'1'}});
if(r.redirected&&/\\/login/.test(r.url)){location.reload();return}
swapIn(new DOMParser().parseFromString(await r.text(),'text/html'));
}catch{
if(mine)mine.remove();if(wait)wait.remove();ta.value=text;
const st=document.getElementById('voice-status');if(st)st.textContent=f.dataset.offline||'';
}finally{f.classList.remove('sending');ta.focus()}
});
}
})()`;
export const PUSH_CSP_HASH = `'sha256-${createHash('sha256').update(PUSH_SCRIPT).digest('base64')}'`;
