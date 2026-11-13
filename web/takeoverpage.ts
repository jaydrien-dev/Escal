import { createHash } from 'node:crypto';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';

// The live view page (founder, 13 Nov 2026): the helper's browser as a picture that refreshes, your clicks put back in, a box to type, a few keys, scrolling, and "hand back".
// Only this page can reach it, only while the question is open; leaving it open does nothing by itself. What you type is not recorded.
// One fixed script (allowed by its hash like the others); the address it talks to comes from the page, not from the script.
export const TAKEOVER_SCRIPT = `(function(){var img=document.getElementById('view'),base=img.getAttribute('data-base'),busy=false,gone=false;
function tick(){if(busy||gone)return;busy=true;fetch(base+'/shot',{cache:'no-store'}).then(function(r){if(!r.ok){gone=true;document.getElementById('gone').hidden=false;return null}return r.blob()}).then(function(b){if(b){var u=URL.createObjectURL(b);var old=img.src;img.src=u;if(old&&old.indexOf('blob:')===0)URL.revokeObjectURL(old)}}).catch(function(){}).then(function(){busy=false})}
function send(o){return fetch(base+'/input',{method:'POST',body:new URLSearchParams(o)}).then(function(){setTimeout(tick,150)})}
img.addEventListener('click',function(e){var r=img.getBoundingClientRect();send({kind:'click',x:Math.round((e.clientX-r.left)*img.naturalWidth/r.width),y:Math.round((e.clientY-r.top)*img.naturalHeight/r.height)})});
document.getElementById('typeit').addEventListener('submit',function(e){e.preventDefault();var i=document.getElementById('txt');if(i.value){send({kind:'type',text:i.value});i.value=''}});
Array.prototype.forEach.call(document.querySelectorAll('[data-key]'),function(b){b.addEventListener('click',function(){send({kind:'key',key:b.getAttribute('data-key')})})});
Array.prototype.forEach.call(document.querySelectorAll('[data-zoom]'),function(b){b.addEventListener('click',function(){document.querySelector('.viewwrap').classList.toggle('zoom')})});
Array.prototype.forEach.call(document.querySelectorAll('[data-dy]'),function(b){b.addEventListener('click',function(){send({kind:'scroll',dy:b.getAttribute('data-dy')})})});
setInterval(tick,900);tick()})();`;
export const TAKEOVER_CSP_HASH = `'sha256-${createHash('sha256').update(TAKEOVER_SCRIPT).digest('base64')}'`;

export function takeoverPage(c: Ctx, o: { threadId: string; formId: string; title: string; intro: string }): string {
  const base = `/chat/t/${o.threadId}/takeover/${o.formId}`;
  const L = (k: string) => esc(t(c.lang, k));
  return page(c, o.title, `<h1>${esc(o.title)}</h1><p class="muted">${esc(o.intro)}</p><p class="muted">${L('view.safety')}</p>`
    + `<div class="viewwrap"><img id="view" data-base="${base}" alt="${L('view.alt')}"></div><p id="gone" class="banner error" role="status" hidden>${L('view.gone')}</p>`
    + `<div class="viewbar"><form id="typeit" class="inline"><label class="sr" for="txt">${L('view.type')}</label><input id="txt" autocomplete="off" placeholder="${L('view.type')}" maxlength="200"> <button>${L('view.typeBtn')}</button></form>`
    + `<button type="button" data-key="Enter">Enter</button><button type="button" data-key="Tab">Tab</button><button type="button" data-key="Backspace">Backspace</button>`
    + `<button type="button" data-zoom="1">${L('view.zoom')}</button><button type="button" data-dy="-500">${L('view.up')}</button><button type="button" data-dy="500">${L('view.down')}</button></div>`
    + `<form method="post" action="${base.replace('/takeover/', '/form/')}/done"><button class="primary">${L('forms.handBack')}</button></form>`
    + `<script>${TAKEOVER_SCRIPT}</script>`);
}
