import { createHash } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { AccountError, visibleAssignments } from '../accounts/accounts.ts';
import { viewVersion } from '../workflows/engine.ts';
import { stepReviews } from '../workflows/evidence.ts';
import { shadowReport, type ShadowReport } from '../workflows/shadow.ts';
import { isAgentWorkflow } from '../workflows/design.ts';
import { taskCounts } from '../workflows/tasks.ts';
import { usageToday, type Usage } from '../workflows/usage.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';
import { btn } from './tab-pages.ts';

// Operations: the business's rules (its running workflows) as plain numbered steps. Everyone sees them; changing one is done in
// a Builder chat and only becomes live through the normal approval. Read from real records on load.
export interface Step { id: string; kind: string; label: string; approval: boolean; evidence: string | null; unconfirmed: boolean; by: string | null; notes: string[] }
export interface Lane {
  id: string; versionId: string; name: string; trigger: string; steps: Step[]; version: number;
  state: 'live' | 'practice'; waiting: number;
}
export interface OpsView {
  admin: boolean; subs: Lane[]; shadow: ShadowReport | null; tasks: { open: number; overdue: number }; usage: Usage | null;
}

async function lane(a: Actor, w: { id: string }, versionId: string, state: Lane['state'], waiting: number): Promise<Lane | null> {
  try {
    const v = await viewVersion(a.dal, versionId), reviews = await stepReviews(a.dal, versionId);
    const [start, ...rest] = v.diagram.nodes;
    return { id: w.id, versionId, name: v.name, trigger: start.label, version: v.version, state, waiting, steps: rest.map((x) => ({ id: x.id, kind: x.kind, label: x.label, approval: x.needs_approval, by: x.by, notes: x.notes, evidence: reviews.get(x.id)?.evidence ?? null, unconfirmed: reviews.has(x.id) && !reviews.get(x.id)!.confirmed })) };
  } catch (e) { if (e instanceof AccountError) return null; throw e; } // a version that no longer passes the checks is left out
}

export async function operationsView(a: Actor): Promise<OpsView> {
  const pending = await a.dal.find<{ workflow_id: string | null }>('approvals', { status: 'pending' });
  const waitingFor = (id: string) => pending.filter((p) => p.workflow_id === id).length;

  // Workflows that are on. Agents' own workflows are the agents, so they are not listed. A person sees only what they may.
  const seen = await visibleAssignments(a);
  const subs: Lane[] = [];
  for (const w of await a.dal.find<{ id: string; name: string; active_version_id: string | null; dry_run: boolean }>('workflows')) {
    if (!w.active_version_id || isAgentWorkflow(w.name)) continue;
    if (seen !== null && !seen.some((s) => s.kind === 'workflow' && s.ref === w.id)) continue;
    const l = await lane(a, w, w.active_version_id, w.dry_run ? 'practice' : 'live', waitingFor(w.id));
    if (l) subs.push(l);
  }
  const admin = a.role === 'admin';
  return { admin, usage: admin ? await usageToday(a.dal) : null, tasks: await taskCounts(a.dal), subs, shadow: admin && a.mfaVerified ? await shadowReport(a) : null };
}

// --- live update ------------------------------------------------------------------------------
// Every few seconds the page asks for itself again and swaps in the canvas, only when it changed (so the
// animations do not restart). The page's security policy allows
// this one script by its hash and nothing else.
export const LIVE_SCRIPT = "(()=>{const sel=['.ops-canvas'];const tick=async()=>{if(document.hidden)return;try{const r=await fetch('/business',{credentials:'same-origin'});if(!r.ok)return;const d=new DOMParser().parseFromString(await r.text(),'text/html');for(const s of sel){const a=document.querySelector(s),b=d.querySelector(s);if(a&&b&&a.innerHTML!==b.innerHTML)a.innerHTML=b.innerHTML}}catch{}};setInterval(tick,5000)})()";
export const LIVE_CSP_HASH = `'sha256-${createHash('sha256').update(LIVE_SCRIPT).digest('base64')}'`;

// --- drawing -----------------------------------------------------------------------------------
const steps = (c: Ctx, l: Lane) => `<ol class="flow"><li class="start" style="--i:0"><span class="step-n" aria-hidden="true">▶</span><span class="step-kind">${esc(t(c.lang, 'ops.starts'))}</span><span class="step-label">${esc(l.trigger)}</span></li>`
  + l.steps.map((s, i) => `<li${s.approval ? ' class="approval"' : ''} style="--i:${i + 1}"><span class="step-n" aria-hidden="true">${i + 1}</span>`
    + `<span class="step-kind">${esc(s.approval ? t(c.lang, 'ops.approve') : s.kind)}</span><span class="step-label">${esc(s.label)}</span>${s.by ? `<span class="step-by muted">${esc(t(c.lang, 'ops.by', { who: s.by }))}</span>` : ''}`
    + (s.unconfirmed ? ` <span class="tag">${esc(t(c.lang, 'ops.unconfirmed'))}</span>` : '')
    + s.notes.map((n) => `<span class="step-by muted">${esc(n)}</span>`).join('') + (s.evidence ? `<span class="muted">${esc(s.evidence)}</span>` : '') + '</li>').join('') + '</ol>';

const tags = (c: Ctx, l: Lane) => `<span class="tag"><span class="dot ${l.state}" aria-hidden="true"></span>${esc(t(c.lang, `ops.state.${l.state}`))}</span>`
  + (l.waiting ? ` <span class="tag">${esc(t(c.lang, 'ops.waiting', { n: l.waiting }))}</span>` : '');

// Practice mode ends with one tap by an admin (audited). It still asks before it changes anything or contacts anyone. How well it has matched
// your people so far is shown beside the button; there is no number it has to reach (that is the founder's decision, not set).
const modeButton = (c: Ctx, v: OpsView, l: Lane) => {
  if (!v.admin || (l.state !== 'practice' && l.state !== 'live')) return '';
  if (l.state === 'live') return `<details><summary>${esc(t(c.lang, 'ops.backToPractice'))}</summary>${btn(c, 'ops.backToPracticeBtn', `/business/workflows/${l.id}/practice`)}</details>`;
  const r = v.shadow, compared = r ? r.same + r.different : 0;
  return `<p class="muted">${esc(t(c.lang, 'ops.realHint'))}${compared ? ` ${esc(t(c.lang, 'ops.realMatch', { same: r!.same, n: compared }))}` : ''}</p>` + btn(c, 'ops.real', `/business/workflows/${l.id}/real`, 'primary');
};

const subLanes = (c: Ctx, v: OpsView) => `<h2>${esc(t(c.lang, 'ops.subTitle'))}</h2>`
  + (v.subs.length ? `<div class="subs">${v.subs.map((l) => `<section class="lane sub ${l.state}"><div class="lane-head"><h3>${esc(l.name)}</h3>${tags(c, l)}</div>${steps(c, l)}${modeButton(c, v, l)}</section>`).join('')}</div>`
    : `<p class="muted">${esc(t(c.lang, 'ops.noSubs'))}</p>`);

const pct = (x: number | null) => (x === null ? null : `${Math.round(x * 100)}%`);
// Totals for the whole business, folded. Nothing in it is broken down by person.
const shadowFold = (c: Ctx, r: ShadowReport) => `<details class="fold"><summary>${esc(t(c.lang, 'shadow.title'))}</summary><p class="muted">${esc(t(c.lang, 'shadow.intro'))}</p><ul class="list">`
  + [t(c.lang, 'shadow.runs', { n: r.runs }), t(c.lang, 'shadow.same', { n: r.same }), t(c.lang, 'shadow.different', { n: r.different }), t(c.lang, 'shadow.noneSeen', { n: r.noneSeen }),
    t(c.lang, 'shadow.waiting', { n: r.waiting + r.undecided }), pct(r.matchRate) ? t(c.lang, 'shadow.match', { pct: pct(r.matchRate)! }) : t(c.lang, 'shadow.matchNone'),
    t(c.lang, 'shadow.byHand', { n: r.byHand }), pct(r.coverage) ? t(c.lang, 'shadow.coverage', { pct: pct(r.coverage)! }) : t(c.lang, 'shadow.coverageNone')].map((x) => `<li>${esc(x)}</li>`).join('')
  + `</ul><p class="muted">${esc(t(c.lang, 'shadow.totalsOnly'))}</p></details>`;

export function operationsBody(c: Ctx, v: OpsView): string {
  const canvas = `<div class="ops-canvas">${subLanes(c, v)}</div>`;
  return `<h2>${esc(t(c.lang, 'ops.title'))}</h2><p class="muted">${esc(t(c.lang, v.admin ? 'ops.intro.admin' : 'ops.intro.staff'))}</p><p class="muted">${esc(t(c.lang, 'ops.auto'))}</p>`
    + (v.usage ? `<p class="muted">${esc(t(c.lang, v.usage.paused ? 'ops.usagePaused' : 'ops.usage', { calls: v.usage.calls, limit: v.usage.limit, stopped: v.usage.stopped }))}</p>` : '')
    + (v.tasks.open ? `<p class="muted">${esc(t(c.lang, 'ops.tasks', { open: v.tasks.open, overdue: v.tasks.overdue }))}</p>` : '')
    + (v.admin ? `<p><a class="btn" href="/chat">${esc(t(c.lang, 'ops.rulesInChat'))}</a></p>` : '') + canvas + (v.shadow ? shadowFold(c, v.shadow) : '') + `<script>${LIVE_SCRIPT}</script>`;
}
