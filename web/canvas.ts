import type { Plan, SectionKey, Stage } from '../plan/plan.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';
import { createHash } from 'node:crypto';
import { MIC } from './room.ts';

// The "My business" canvas (founder, 24 Nov 2026: "too texty, I just want a grid / canvas and a chatbox"). Pieces that draw it: a flow diagram made from the plan by plain code (no model, nothing run from helper text),
// the stage ribbon, and the styles. Colours are the design variables only.
const short = (s: string, n: number) => { const x = s.replace(/\s+/g, ' ').replace(/^[-*] /, '').trim(); return x.length > n ? `${x.slice(0, n - 1).trimEnd()}…` : x; };
const wrap = (s: string, per: number, lines: number): string[] => {
  const out: string[] = []; let cur = '';
  for (const w of s.replace(/\s+/g, ' ').trim().split(' ')) {
    if ((cur + ' ' + w).trim().length > per) { if (cur) out.push(cur); cur = w.length > per ? `${w.slice(0, per - 1)}…` : w; } else cur = (cur + ' ' + w).trim();
    if (out.length === lines) break;
  }
  if (cur && out.length < lines) out.push(cur);
  const used = out.join(' ').length;
  if (s.replace(/\s+/g, ' ').trim().length > used + 1 && out.length) out[out.length - 1] = `${out[out.length - 1].replace(/…$/, '').slice(0, per - 1)}…`;
  return out.slice(0, lines);
};
// The first line of a part, for a tile and for a box on the diagram.
export const gist = (text: string | undefined, n = 110) => (text ? short(text.split('\n').map((l) => l.trim()).find(Boolean) ?? '', n) : '');

const NODES: { k: SectionKey; x: number; y: number }[] = [
  { k: 'reach', x: 10, y: 20 }, { k: 'customers', x: 220, y: 20 }, { k: 'offer', x: 430, y: 20 }, { k: 'earns', x: 640, y: 20 }, { k: 'problem', x: 220, y: 160 },
];
const W = 170, H = 100;

/** Who it is for, the problem, what is sold and how it earns, as boxes and arrows. A box with nothing written is dashed and says so. */
export function flowSvg(c: Ctx, plan: Plan | null): string {
  const box = (n: (typeof NODES)[number]) => {
    const text = gist(plan?.sections[n.k]?.text, 70), has = !!text, lines = wrap(text, 17, 3);
    return `<g class="${has ? 'fn on' : 'fn'}" transform="translate(${n.x} ${n.y})"><rect width="${W}" height="${H}" rx="12"/><text class="fl" x="12" y="24">${esc(t(c.lang, `bz.flow.${n.k}`))}</text>`
      + (has ? lines.map((l, i) => `<text class="ft" x="12" y="${50 + i * 20}">${esc(l)}</text>`).join('') : `<text class="ft dim" x="12" y="54">${esc(t(c.lang, 'bz.flow.empty'))}</text>`) + '</g>';
  };
  const arrow = (x1: number, y1: number, x2: number, y2: number) => `<path class="fa" d="M${x1} ${y1}L${x2} ${y2}" marker-end="url(#ah)"/>`;
  return `<svg class="flow" viewBox="0 0 820 280" role="img" aria-label="${esc(t(c.lang, 'bz.flow.title'))}" xmlns="http://www.w3.org/2000/svg"><title>${esc(t(c.lang, 'bz.flow.title'))}</title>`
    + '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="fh" d="M0 0L10 5L0 10z"/></marker></defs>'
    + arrow(182, 70, 218, 70) + arrow(392, 70, 428, 70) + arrow(602, 70, 638, 70) + arrow(305, 158, 305, 124) + arrow(392, 200, 515, 124)
    + NODES.map(box).join('') + '</svg>';
}

/** Idea, Plan, Running as three steps with the current one marked. */
export function ribbon(c: Ctx, stage: Stage): string {
  const order: Stage[] = ['ideation', 'plan', 'running'], at = order.indexOf(stage);
  return `<ol class="ribbon" aria-label="${esc(t(c.lang, 'bz.ribbon'))}">${order.map((s, i) => `<li class="${i < at ? 'past' : i === at ? 'now' : ''}"${i === at ? ' aria-current="step"' : ''}>${esc(t(c.lang, `bz.step.${s}`))}</li>`).join('')}</ol>`;
}

// The box beside the canvas: the microphone puts the words into the box, and a chosen document shows its name. Nothing else runs here.
export const BIZ_SCRIPT = `${MIC}(()=>{const sb=()=>{const m=document.querySelector('.bz-msgs');if(m)m.scrollTop=m.scrollHeight};sb();new MutationObserver(sb).observe(document.body,{childList:true,subtree:true});const f=document.querySelector('.bz-send');if(!f)return;const ta=f.querySelector('textarea'),b=f.querySelector('.bz-mic'),n=document.querySelector('.bz-note'),fi=f.querySelector('input[type=file]'),fn=f.querySelector('.bz-file');mic(b,ta,m=>{n.textContent=m||''},f.dataset);if(fi)fi.addEventListener('change',()=>{fn.textContent=fi.files[0]?fi.files[0].name:''})})();`;
export const BIZ_CSP_HASH = `'sha256-${createHash('sha256').update(BIZ_SCRIPT).digest('base64')}'`;
