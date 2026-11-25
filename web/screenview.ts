import { createHash } from 'node:crypto';
import type { ScreenInfo } from '../portals/screens.ts';
import { capLabel } from '../config/usage.ts';
import { icon } from './icons.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';
import type { Hint } from './suggest.ts';

// Helper screens on the page (founder, 15 Nov 2026). Three pieces share one fixed script (allowed by its hash like the others): a small tile on the Helpers page, a large stage with tabs in
// every chat, and a page of its own for one screen. The script only asks this server for pictures and for the list of screens; it never talks to a machine. It does nothing while the tab is hidden,
// and the chat stage does nothing at all until a person picks a layout other than "off".
const names = (c: Ctx) => Object.fromEntries(['sales', 'admin', 'secretary', 'marketing', 'research', 'accounting'].map((k) => [k, t(c.lang, `helper.name.${k}`)]));
const words = (c: Ctx) => JSON.stringify(Object.fromEntries(['finished', 'none', 'ask', 'yes', 'no', 'wait', 'driving', 'other', 'cannot', 'you', 'helper', 'failed', 'stopping', 'starting', 'home', 'live', 'reading', 'booting', 'hint', 'thinking', 'talking', 'doing', 'stuck', 'done', 'idle', 'stage', 'flowEmpty', 'flowTitle', 'feed'].map((k) => [k, t(c.lang, `screen.js.${k}`, { who: '{who}' })]))); // {who} is filled in by the script, with the helper's name
const attr = (c: Ctx) => `data-names="${esc(JSON.stringify(names(c)))}" data-text="${esc(words(c))}"`;

export const SCREEN_SCRIPT = `(function(){
var $=function(s,r){return(r||document).querySelector(s)},$$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};
var hidden=document.hidden;document.addEventListener('visibilitychange',function(){hidden=document.hidden});
function post(u,o){return fetch(u,{method:'POST',body:new URLSearchParams(o||{}),credentials:'same-origin'}).then(function(r){if(!r.ok)return r.text().then(function(x){throw new Error(x.replace(/<[^>]*>/g,'').slice(0,200))})})}
function J(u){return fetch(u,{credentials:'same-origin',cache:'no-store'}).then(function(r){return r.ok?r.json():{gone:true}})}
function View(root){
var T=JSON.parse(root.getAttribute('data-text')||'{}'),N=JSON.parse(root.getAttribute('data-names')||'{}');
var full=root.getAttribute('data-mode')==='full',img=$('.screen-pic',root),cur=$('.screen-cursor',root),cap=$('.screen-cap',root),term=$('.screen-term',root),st=$('.screen-state',root),ask=$('.screen-ask',root),pad=$('.screen-pad',root),stopb0=$('.screen-stop',root),liveb=$('.screen-live',root),cv=$('.screen-canvas',root),cx=cv&&cv.getContext('2d'),lastEv=0;
var ws=null,liveOn=false,liveFail=false,decoding=false,decAt=0,nextBlob=null,moveQ=null,moveRaf=0,proto=location.protocol==='https:'?'wss:':'ws:';
var streamFailed=false,id=root.getAttribute('data-id')||'',seq=0,busy=false,mine=false,driving=false,taken=false,takeable=false,label='',w=1100,h=800,timer=0,live=true;
var hold=0;
function liveSend(o){if(ws&&ws.readyState===1)ws.send(JSON.stringify(o))}
function drawBlob(b){if(decoding&&Date.now()-decAt<2000){nextBlob=b;return}decoding=true;decAt=Date.now();var done=function(){decoding=false;if(nextBlob){var n=nextBlob;nextBlob=null;drawBlob(n)}};createImageBitmap(b).then(function(m){try{if(cv.width!==m.width||cv.height!==m.height){cv.width=m.width;cv.height=m.height}cx.drawImage(m,0,0);w=m.width;h=m.height;m.close()}finally{done()}},done)}
function liveStop(){if(ws){var s=ws;ws=null;liveOn=false;root.classList.remove('live');try{s.close()}catch(e){}}}
function liveStart(){
if(!full||!cv||!id||ws||liveFail||!window.WebSocket||!window.createImageBitmap)return;
var s=new WebSocket(proto+'//'+location.host+'/screens/'+id+'/live'),opened=false,mineId=id;s.binaryType='blob';ws=s;
s.onopen=function(){opened=true;liveOn=true;cv.hidden=false;if(img)img.hidden=true;unstream();root.classList.add('live')};
s.onmessage=function(e){if(typeof e.data!=='string'){drawBlob(e.data)}else{try{var m=JSON.parse(e.data);if(m.t==='error')msg(m.m)}catch(x){}}};
s.onclose=function(){if(ws===s){ws=null;liveOn=false;root.classList.remove('live')}if(!opened)liveFail=true;else if(mineId===id&&live)setTimeout(function(){go(0)},600)}}
function say(x){if(st)st.textContent=x||''}
function msg(x){say(x);hold=Date.now()+4000}
function who(a){return a?(N[a]||T.helper):T.helper}
function unstream(){if(img&&img.getAttribute('data-stream')){img.removeAttribute('src');img.removeAttribute('data-stream')}}
function setId(n){unstream();liveStop();liveFail=false;if(cv){cv.hidden=true;cx.clearRect(0,0,cv.width,cv.height)}streamFailed=false;lastEv=0;if(liveb)liveb.hidden=true;id=n||'';root.setAttribute('data-id',id);seq=0;if(stopb0)stopb0.hidden=!id;taken=false;mine=false;driving=false;if(img){img.removeAttribute('src');img.hidden=!id}if(term)term.hidden=true;if(cur)cur.hidden=true;if(cap)cap.textContent='';if(ask)ask.hidden=true;if(pad)pad.hidden=true;say(id?'':T.none);if(id)go(0)}
function show(f){
if(f.gone){if(id){liveStop();if(liveb)liveb.hidden=true;if(stopb0)stopb0.hidden=true;if(f.last&&img&&!(cv&&!cv.hidden)){w=f.width||w;h=f.height||h;img.hidden=false;if(term)term.hidden=true;img.removeAttribute('data-stream');img.src='data:image/jpeg;base64,'+f.last}say(T.finished);if(cur)cur.hidden=true;if(pad)pad.hidden=true;root.classList.remove('driving')}return false}
label=f.label||'';takeable=f.takeable;taken=!!f.taken;mine=!!(f.taken&&f.taken.mine);driving=mine&&f.taken.driving;
if(f.kind==='browser'){if(!liveOn){w=f.width;h=f.height}if(term)term.hidden=true;
if(full&&f.live&&cv&&!liveFail&&window.WebSocket)liveStart();
if(!liveOn){img.hidden=false;
if(full&&f.stream&&!streamFailed&&(liveFail||!cv||!window.WebSocket)){if(img.getAttribute('data-stream')!==id){img.setAttribute('data-stream',id);img.src='/screens/'+id+'/stream'}}else if(f.jpeg){img.src='data:image/jpeg;base64,'+f.jpeg}}}
else{if(img)img.hidden=true;if(term){term.hidden=false;term.textContent=f.lines.length?f.lines.join('\\n'):'…';term.scrollTop=term.scrollHeight}}
if(liveb)liveb.hidden=false;
f.events.forEach(function(e){lastEv=Date.now();seq=Math.max(seq,e.seq);if(cap)cap.textContent=(e.by==='person'?'':who(label)+': ')+e.text;
if(cur&&e.x!=null&&e.y!=null&&f.kind==='browser'){cur.hidden=false;cur.style.left=(100*e.x/w)+'%';cur.style.top=(100*e.y/h)+'%';var l=$('.screen-who',cur);if(l)l.textContent=e.by==='person'?T.you:who(label);cur.className='screen-cursor a-'+(e.by==='person'?'person':label||'helper')}});
seq=Math.max(seq,f.seq);
if(cap&&!driving&&lastEv&&Date.now()-lastEv>2500&&f.kind==='browser')cap.textContent=who(label)+': '+T.reading;
root.classList.toggle('driving',driving);
if(pad)pad.hidden=!driving;
if(full&&Date.now()>hold){if(mine&&!driving)say(T.wait);else if(driving)say(T.driving);else if(taken)say(T.other);else say(liveOn?T.hint:'')}
return true}
function go(ms){clearTimeout(timer);timer=setTimeout(tick,ms)}
function tick(){
if(!live||!id)return;
if(hidden||(root.offsetParent===null&&full)){unstream();liveStop();go(1500);return}
if(busy){go(200);return}busy=true;var mineId=id;
J('/screens/'+mineId+'/frame?after='+seq+((img&&img.getAttribute('data-stream')===mineId)||liveOn?'&pic=0':'')).then(function(f){if(mineId!==id){go(0);return}var ok=show(f);go(ok?(full?((img&&img.getAttribute('data-stream'))||liveOn?300:(driving?350:700)):2000):3000)}).catch(function(){go(3000)}).then(function(){busy=false})}
if(img&&full){img.addEventListener('error',function(){if(img.getAttribute('data-stream')&&!img.naturalWidth){streamFailed=true;unstream()}});img.addEventListener('click',function(e){
if(!id)return;
if(driving){var r=img.getBoundingClientRect();post('/screens/'+id+'/input',{kind:'click',x:Math.round((e.clientX-r.left)*w/r.width),y:Math.round((e.clientY-r.top)*h/r.height)}).then(function(){go(120)},function(x){msg(x.message)});return}
if(taken){msg(T.other);return}
if(!takeable){msg(T.cannot);return}
post('/screens/'+id+'/takeover',{on:'1'}).then(function(){taken=true;mine=true;say(T.wait);go(100)},function(x){msg(x.message)})})}
if(cv&&full){
function ripple(e){var d=document.createElement('span');d.className='screen-ripple';d.style.left=e.clientX+'px';d.style.top=e.clientY+'px';document.body.appendChild(d);setTimeout(function(){d.remove()},450)}
function pos(e){var r=cv.getBoundingClientRect();return{x:Math.round((e.clientX-r.left)*cv.width/r.width),y:Math.round((e.clientY-r.top)*cv.height/r.height)}}
function btn(e){return e.button===2?'right':e.button===1?'middle':'left'}
cv.addEventListener('mousemove',function(e){if(!liveOn||!mine)return;moveQ=pos(e);if(!moveRaf)moveRaf=requestAnimationFrame(function(){moveRaf=0;if(moveQ){liveSend({t:'move',x:moveQ.x,y:moveQ.y});moveQ=null}})});
cv.addEventListener('mousedown',function(e){if(!liveOn)return;e.preventDefault();cv.focus();if(taken&&!mine){msg(T.other);return}if(!mine){mine=true;liveSend({t:'takeover'});say(T.driving);root.classList.add('driving')}var p=pos(e);liveSend({t:'down',x:p.x,y:p.y,b:btn(e)});ripple(e)});
cv.addEventListener('mouseup',function(e){if(!liveOn||!mine)return;var p=pos(e);liveSend({t:'up',x:p.x,y:p.y,b:btn(e)})});
cv.addEventListener('wheel',function(e){if(!liveOn||!mine)return;e.preventDefault();liveSend({t:'wheel',dx:Math.round(e.deltaX),dy:Math.round(e.deltaY)})},{passive:false});
cv.addEventListener('keydown',function(e){if(!liveOn||!mine||e.isComposing||e.key==='Process')return;e.preventDefault();liveSend({t:'key',k:e.key,d:'down'})});
cv.addEventListener('keyup',function(e){if(!liveOn||!mine||e.isComposing||e.key==='Process')return;e.preventDefault();liveSend({t:'key',k:e.key,d:'up'})});
cv.addEventListener('paste',function(e){if(!liveOn||!mine)return;var t=(e.clipboardData&&e.clipboardData.getData('text'))||'';if(t){e.preventDefault();liveSend({t:'text',s:t})}});
cv.addEventListener('contextmenu',function(e){if(liveOn)e.preventDefault()})}
var stopb=$('.screen-stop',root);if(stopb)stopb.addEventListener('click',function(){if(!id)return;post('/screens/'+id+'/stop',{}).then(function(){msg(T.stopping)},function(x){msg(x.message)})});
if(ask){$('.screen-yes',ask).addEventListener('click',function(){ask.hidden=true;post('/screens/'+id+'/takeover',{on:'1'}).then(function(){taken=true;mine=true;say(T.wait);go(100)},function(x){msg(x.message)})});$('.screen-no',ask).addEventListener('click',function(){ask.hidden=true})}
if(pad){var b=$('.screen-back',pad);if(b)b.addEventListener('click',function(){post('/screens/'+id+'/takeover',{on:'0'}).then(function(){driving=false;mine=false;taken=false;pad.hidden=true;root.classList.remove('driving');go(100)},function(x){msg(x.message)})});
var f=$('form',pad);if(f)f.addEventListener('submit',function(e){e.preventDefault();var i=$('input',f);if(i.value){post('/screens/'+id+'/input',{kind:'type',text:i.value}).then(function(){go(120)},function(x){msg(x.message)});i.value=''}});
$$('[data-key]',pad).forEach(function(k){k.addEventListener('click',function(){post('/screens/'+id+'/input',{kind:'key',key:k.getAttribute('data-key')}).then(function(){go(120)},function(x){msg(x.message)})})});
$$('[data-dy]',pad).forEach(function(k){k.addEventListener('click',function(){post('/screens/'+id+'/input',{kind:'scroll',dy:k.getAttribute('data-dy')}).then(function(){go(120)},function(x){msg(x.message)})})})}
return{note:say,set:setId,stop:function(){live=false;clearTimeout(timer);unstream()},start:function(){if(!live){live=true;go(0)}},id:function(){return id}}}
$$('.screen[data-mode="tile"]').forEach(function(r){var v=View(r);v.set(r.getAttribute('data-id'))});
$$('.screen[data-mode="full"][data-fixed]').forEach(function(r){var v=View(r);v.set(r.getAttribute('data-id'))});
var stage=$('.screen-stage[data-thread]'),shell=$('.chat-shell')||$('.cl-shell');
if(stage&&shell){
var root=$('.screen',stage),v=View(root),bar=$('.screen-tabs',stage),home=$('.screen-home',stage),note=$('.home-note',stage),T=JSON.parse(stage.getAttribute('data-text')||'{}'),N=JSON.parse(stage.getAttribute('data-names')||'{}'),picked='home',known={},info={},ended={},list=[],listTimer=0,asked='';
var sw=$$('[data-layout]');
function layout(x){try{localStorage.setItem('escal.screen',x)}catch(e){}shell.setAttribute('data-layout',x);sw.forEach(function(b){b.setAttribute('aria-pressed',b.getAttribute('data-layout')===x?'true':'false')})}
function select(x,byPerson){picked=x;stage.classList.toggle('open',x==='home'&&!!byPerson);if(x==='home'){v.set('');root.hidden=true;home.hidden=false}else{home.hidden=true;root.hidden=false;v.set(x)}tabs()}
function tabs(){bar.textContent='';var h=document.createElement('button');h.type='button';h.className='screen-tab'+(picked==='home'?' on':'');h.textContent=T.home;h.addEventListener('click',function(){if(picked==='home')stage.classList.toggle('open');else select('home',true)});bar.appendChild(h);var all=list.slice();Object.keys(ended).forEach(function(k){if(info[k])all.push(info[k])});all.forEach(function(s){var b=document.createElement('button');b.type='button';b.className='screen-tab'+(s.runId===picked?' on':'')+(ended[s.runId]?' ended':'');b.textContent=(N[s.agent]||T.helper)+' · '+s.title+(ended[s.runId]?' ✓':'');b.addEventListener('click',function(){if(s.runId!==picked)select(s.runId)});bar.appendChild(b)})}
function ago(s){var d=Math.max(0,Math.round((Date.now()-new Date(s).getTime())/1000));return d<60?d+'s':d<3600?Math.round(d/60)+'m':Math.round(d/3600)+'h'}
function flow(f){var fl=$('.home-flow',home);if(!fl||!f)return;var tr=$('.flow-track',fl),i=f.stages.indexOf(f.stage);tr.textContent='';if(f.client){f.stages.forEach(function(s,n){var li=document.createElement('li');li.className='flow-stage'+(s===f.stage?' on':'')+(i>=0&&n<i?' past':'');li.textContent=s;tr.appendChild(li)});if(i<0&&f.stage){var l=document.createElement('li');l.className='flow-stage on lost';l.textContent=f.stage;tr.appendChild(l)}}
$$('.flow-actor',fl).forEach(function(el){var a=el.getAttribute('data-agent'),s=f.actors[a]||{kind:'idle',detail:''},cap=$('.flow-cap',el);el.setAttribute('data-state',s.kind);cap.textContent=s.kind==='idle'?T.idle:s.kind==='talking'?T.talking+' '+(N[s.detail]||s.detail):s.kind==='doing'?T.doing+(s.detail?': '+s.detail:''):s.kind==='stuck'?T.stuck:s.kind==='done'?T.done:T.thinking;var cd=document.querySelector('.helpcard[data-agent='+a+']');if(cd){cd.setAttribute('data-state',s.kind);cd.querySelector('.card-state').textContent=cap.textContent}});
var ev=$('.flow-events',fl);ev.textContent='';f.events.forEach(function(e){var li=document.createElement('li');li.className='flow-event ev-'+e.kind;var who=e.agent?(N[e.agent]||e.agent):T.stage;li.textContent=who+' '+(e.kind==='stage'?'→ '+e.detail:e.kind==='talking'?T.talking+' '+(N[e.detail]||e.detail):e.kind==='doing'?T.doing+': '+e.detail:e.kind==='stuck'?T.stuck:e.kind==='done'?T.done:T.thinking)+' · '+ago(e.at);ev.appendChild(li)});var em=$('.flow-empty',fl);if(em)em.hidden=!!(f.events.length||f.client||Object.keys(f.actors).length)}
function poll(){
J('/screens?thread='+stage.getAttribute('data-thread')).then(function(r){list=r.screens||[];
list.slice().reverse().forEach(function(s){if(!known[s.runId]){known[s.runId]=1;select(s.runId)}});
list.forEach(function(s){info[s.runId]=s;delete ended[s.runId]});
Object.keys(info).forEach(function(k){if(!list.some(function(s){return s.runId===k})&&!ended[k])ended[k]=Date.now()});
Object.keys(ended).forEach(function(k){if(Date.now()-ended[k]>25000){delete ended[k];delete info[k];if(picked===k)select('home')}});
var tk=document.querySelector('[data-takeover-screen]');if(tk){var tid=tk.getAttribute('data-takeover-screen');if(tid!==asked&&list.some(function(s){return s.runId===tid})){asked=tid;select(tid)}}else asked='';
var w=r.working||[];
flow(r.flow);
$$('.helpcard',home).forEach(function(c){c.classList.toggle('on',w.indexOf(c.getAttribute('data-agent'))>=0)});
if(note)note.textContent=(w.length&&!list.length&&picked==='home')?(r.booting?T.booting:T.starting).replace('{who}',N[w[0]]||T.helper):'';
tabs()}).catch(function(){}).then(function(){listTimer=setTimeout(poll,hidden?6000:3000)})}
$$('.cmd',home).forEach(function(b){b.addEventListener('click',function(){var ta=document.getElementById('msg');if(!ta)return;var s=b.getAttribute('data-say')||'';ta.value=s;ta.focus();var i=s.indexOf('…');if(i>=0)ta.setSelectionRange(i,i+1)})});
sw.forEach(function(b){b.addEventListener('click',function(){layout(b.getAttribute('data-layout'))})});
var saved='side';try{saved=localStorage.getItem('escal.screen')||'side'}catch(e){}
layout(['side','top','theater'].indexOf(saved)>=0?saved:'side');select('home');poll()}
var watch=$('[data-screens-watch]');
if(watch){var have=$$('.screen[data-mode="tile"]').map(function(r){return r.getAttribute('data-id')}).sort().join();
var chk=function(){if(hidden){setTimeout(chk,6000);return}J('/screens').then(function(r){if(!r.screens){setTimeout(chk,6000);return}var now=r.screens.map(function(s){return s.runId}).sort().join(),a=document.activeElement,typing=a&&(a.tagName==='TEXTAREA'||(a.tagName==='INPUT'&&a.value));if(now!==have&&!typing){location.reload();return}setTimeout(chk,6000)}).catch(function(){setTimeout(chk,6000)})};
setTimeout(chk,6000)}
})();`;
export const SCREEN_CSP_HASH = `'sha256-${createHash('sha256').update(SCREEN_SCRIPT).digest('base64')}'`;

const who = (c: Ctx, s: Pick<ScreenInfo, 'agent' | 'title'>) => `${s.agent ? t(c.lang, `helper.name.${s.agent}`) : t(c.lang, 'screen.helper')} · ${s.title}`;

/** The one place a picture, a cursor with the helper's name, a line saying what it is doing, and (in the large version) the take-over controls are drawn. */
function view(c: Ctx, o: { id: string; mode: 'tile' | 'full'; fixed?: boolean; hidden?: boolean }): string {
  const full = o.mode === 'full';
  return `<div class="screen${full ? ' screen-full' : ' screen-small'}" data-mode="${o.mode}" data-id="${esc(o.id)}"${o.fixed ? ' data-fixed="1"' : ''}${o.hidden ? ' hidden' : ''} ${attr(c)}>`
    + `<div class="screen-frame">${full ? `<span class="screen-live" hidden><i></i>${esc(t(c.lang, 'screen.js.live'))}</span><canvas class="screen-canvas" tabindex="0" hidden aria-label="${esc(t(c.lang, 'screen.alt'))}"></canvas>` : ''}<img class="screen-pic" alt="${esc(t(c.lang, 'screen.alt'))}"${o.id ? '' : ' hidden'}><pre class="screen-term" hidden aria-label="${esc(t(c.lang, 'screen.terminal'))}"></pre>`
    + `<span class="screen-cursor" hidden><i class="screen-arrow"></i><b class="screen-who"></b></span></div>`
    + `<p class="screen-cap muted" role="status" aria-live="off"></p><p class="screen-state muted" role="status"></p>`
    + (full ? `<button type="button" class="iconbtn screen-stop" hidden aria-label="${esc(t(c.lang, 'screen.stop'))}" title="${esc(t(c.lang, 'screen.stop'))}">${icon('stop')}</button>` : '')
    + (full ? `<div class="screen-ask" hidden><p class="screen-q"></p><button type="button" class="primary screen-yes">${esc(t(c.lang, 'screen.takeOver'))}</button> <button type="button" class="screen-no">${esc(t(c.lang, 'screen.notNow'))}</button></div>`
      + `<div class="screen-pad" hidden><p class="muted">${esc(t(c.lang, 'screen.safety'))}</p><form class="inline"><label class="sr" for="sp-type">${esc(t(c.lang, 'view.type'))}</label><input id="sp-type" autocomplete="off" maxlength="200" placeholder="${esc(t(c.lang, 'view.type'))}"> <button>${esc(t(c.lang, 'view.typeBtn'))}</button></form>`
      + `<button type="button" data-key="Enter">Enter</button><button type="button" data-key="Tab">Tab</button><button type="button" data-key="Backspace">Backspace</button><button type="button" data-dy="-500">${esc(t(c.lang, 'view.up'))}</button><button type="button" data-dy="500">${esc(t(c.lang, 'view.down'))}</button>`
      + ` <button type="button" class="primary screen-back">${esc(t(c.lang, 'screen.handBack'))}</button></div>` : '')
    + '</div>';
}

/** A small live tile for the Helpers page: it opens the screen on a page of its own. */
export const screenTile = (c: Ctx, s: ScreenInfo) => `<div class="screen-tile"><a class="screen-link" href="/screens/${esc(s.runId)}" aria-label="${esc(t(c.lang, 'screen.open', { who: who(c, s) }))}">${esc(who(c, s))}</a>${view(c, { id: s.runId, mode: 'tile' })}</div>`;

// The Home tab (founder, 15 Nov 2026: "we are not clear about what our platform's agents can do"): while no helper is using a screen, the chat's panel shows the six helpers, what each does and a few phrases to
// start with (a tap puts the phrase in the message box, with the blank part selected), then three plain facts: that every action waits for approval, whether sending is on, and (for admins) today's AI calls.
const HELPERS_HOME = ['sales', 'research', 'admin', 'secretary', 'marketing', 'accounting'] as const;
export interface HomeFacts { noBox?: boolean; sending: boolean; usage: { calls: number; limit: number } | null; hints?: Record<string, Hint[]> }
function homePanel(c: Ctx, h: HomeFacts): string {
  const L = (k: string) => esc(t(c.lang, k));
  // What is really going on first (from the business's own records), then the fixed starter phrases to make three.
  const cmds = (k: string) => [...(h.hints?.[k] ?? []).map((x) => t(c.lang, `home.hint.${x.key}`, x.vars)), ...[1, 2, 3].map((n) => t(c.lang, `home.cmd.${k}.${n}`))].slice(0, 3);
  const card = (k: string) => `<article class="helpcard" data-agent="${k}"><header><span class="avatar a-${k}" aria-hidden="true">${icon(k)}</span><strong>${L(`helper.name.${k}`)}</strong><span class="workdot" title="${L('home.working')}"></span></header>`
    + `<p class="muted">${L(`home.does.${k}`)}</p><p class="card-state" role="status"></p>${h.noBox ? '' : `<p class="cmds">${cmds(k).map((s) => `<button type="button" class="cmd" data-say="${esc(s)}">${esc(s)}</button>`).join('')}</p>`}</article>`;
  const fact = (label: string, value: string) => `<div class="fact"><span class="muted">${esc(label)}</span><strong>${esc(value)}</strong></div>`;
  // Top: the live picture (stage line, who is acting, latest events), filled in by the script. Bottom: the six helpers and their starter phrases.
  const actor = (k: string) => `<li class="flow-actor" data-agent="${k}" data-state="idle"><span class="avatar a-${k}" aria-hidden="true">${icon(k)}</span><span class="flow-name">${L(`helper.name.${k}`)}</span><span class="flow-cap muted"></span></li>`;
  const flow = `<div class="home-flow"><h2>${L('screen.js.flowTitle')}</h2><ol class="flow-track" aria-label="${L('screen.js.stage')}"></ol><ul class="flow-actors">${HELPERS_HOME.map(actor).join('')}</ul><ol class="flow-events" aria-label="${L('screen.js.feed')}"></ol><p class="flow-empty muted">${L('screen.js.flowEmpty')}</p></div>`;
  return `<div class="screen-home">${flow}<div class="home-bottom"><h2>${L('home.title')}</h2><p class="muted">${L(h.noBox ? 'home.hintBriefing' : 'home.hint')}</p><p class="home-note muted" role="status"></p>`
    + `<div class="helpcards">${HELPERS_HOME.map(card).join('')}</div>`
    + `<div class="facts">${fact(t(c.lang, 'home.approval'), t(c.lang, 'home.approvalAsk'))}${fact(t(c.lang, 'home.sending'), t(c.lang, h.sending ? 'home.on' : 'home.off'))}${h.usage ? fact(t(c.lang, 'home.today'), t(c.lang, 'home.calls', { n: h.usage.calls, of: capLabel(h.usage.limit) })) : ''}</div></div></div>`;
}

/** The chat's screen panel: always there. A Home tab (always first, always visible) and one tab for each helper that is using a screen; a new screen is switched to by itself, and Home comes back when it ends. */
export function screenStage(c: Ctx, threadId: string, home: HomeFacts = { sending: false, usage: null }, homeHtml?: string): string {
  return `<section class="screen-panel screen-stage" data-thread="${esc(threadId)}" ${attr(c)} aria-label="${esc(t(c.lang, 'screen.title'))}"><div class="screen-tabs" role="tablist"><button type="button" class="screen-tab on">${esc(t(c.lang, 'screen.js.home'))}</button></div>${homeHtml !== undefined ? `<div class="screen-home">${homeHtml}</div>` : homePanel(c, home)}${view(c, { id: '', mode: 'full', hidden: true })}</section>`;
}
export function layoutSwitch(c: Ctx): string {
  return `<div class="layouts" role="group" aria-label="${esc(t(c.lang, 'screen.layout'))}"><span class="muted">${esc(t(c.lang, 'screen.title'))}</span>`
    + ['side', 'top', 'theater'].map((k) => `<button type="button" data-layout="${k}" aria-pressed="${k === 'side'}">${esc(t(c.lang, `screen.layout.${k}`))}</button>`).join('') + '</div>';
}

/** One screen, large, on its own page (reached from a tile). */
export function screenPage(c: Ctx, s: ScreenInfo): string {
  return page(c, t(c.lang, 'screen.title'), `<p><a href="${s.thread ? `/chat/t/${esc(s.thread)}` : '/chat'}">${esc(t(c.lang, s.thread ? 'screen.toChat' : 'screen.toHelpers'))}</a></p><h1>${esc(who(c, s))}</h1>`
    + `<p class="muted">${esc(t(c.lang, 'screen.note'))}</p>${view(c, { id: s.runId, mode: 'full', fixed: true })}<script>${SCREEN_SCRIPT}</script>`, 'helpers');
}
