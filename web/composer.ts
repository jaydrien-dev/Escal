import { createHash } from 'node:crypto';

// The one small script on the chat session page (founder, 5 Nov 2026), allowed by its hash like the live-update script on Business.
// It only helps the message box: it grows it, sends on Enter (Shift+Enter is a new line), shows the chosen file's name, and records
// a voice message for the microphone. The recording goes to /chat/transcribe and the words come back into the box for the person
// to read and send. Without the script every part still works as a plain form (the microphone just stays off).
// Texts come from the form's data-* attributes, so the script itself has no language in it.
export const COMPOSER_SCRIPT = `(()=>{
const f=document.querySelector('form.composer');if(!f)return;
const t=f.querySelector('textarea'),file=f.querySelector('input[type=file]'),name=f.querySelector('.filename'),mic=f.querySelector('.mic'),st=document.getElementById('voice-status');
const grow=()=>{t.style.height='auto';t.style.height=Math.min(t.scrollHeight,160)+'px'};
t.addEventListener('input',grow);
t.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(t.value.trim()||(file&&file.files.length))f.requestSubmit()}});
if(file)file.addEventListener('change',()=>{name.textContent=file.files[0]?file.files[0].name:''});
if(!mic||mic.disabled||!navigator.mediaDevices||!window.MediaRecorder)return;
const say=m=>{st.textContent=m};
let rec,chunks=[];
mic.addEventListener('click',async()=>{
if(rec&&rec.state==='recording'){rec.stop();return}
try{
const s=await navigator.mediaDevices.getUserMedia({audio:true});
rec=new MediaRecorder(s);chunks=[];
rec.ondataavailable=e=>chunks.push(e.data);
rec.onstop=async()=>{
s.getTracks().forEach(x=>x.stop());mic.setAttribute('aria-pressed','false');say(f.dataset.busy);
try{
const b=new Blob(chunks,{type:rec.mimeType||'audio/webm'});
const r=await fetch('/chat/transcribe',{method:'POST',credentials:'same-origin',headers:{'content-type':b.type},body:b});
const d=await r.json();
if(d.text){t.value=(t.value?t.value+' ':'')+d.text;grow();say('')}else say(d.error||f.dataset.fail)
}catch{say(f.dataset.fail)}
};
rec.start();mic.setAttribute('aria-pressed','true');say(f.dataset.rec)
}catch{say(f.dataset.denied)}
});
})()`;
export const COMPOSER_CSP_HASH = `'sha256-${createHash('sha256').update(COMPOSER_SCRIPT).digest('base64')}'`;
