import type { Actor } from '../accounts/accounts.ts';
import { getArtifact } from '../artifacts/artifacts.ts';
import { milestones, type Milestone } from '../plan/milestones.ts';
import { ownerHtml, ownerView, type OwnerView } from './owner.ts';
import { ageDays, broadSource, listErrands, STALE_DAYS, type Errand } from '../compliance/errands.ts';
import { complianceOn, flagsFor, listRequirements, readDay, type Flag, type Requirement } from '../compliance/requirements.ts';
import { chosenStage, DIRECTION_STEP, planVersions, SECTION_KEYS, SECTIONS, stageOf, type Plan, type SectionKey, type Stage } from '../plan/plan.ts';
import { t } from './i18n.ts';
import { esc, page, when, type Ctx } from './pages.ts';
import { btn } from './tab-pages.ts';

// "My business" (founder, 17 Nov 2026): the plan the Admin helper keeps from everything said in the chat, clear and short, always current. It is only ever read here: it changes through the chat, and a change of direction
// only after the team has judged it and the person has said "Do it" (plan/plan.ts). Plain text is drawn as paragraphs and lists; nothing the helpers wrote is ever run as markup.
export interface BizView { plan: Plan | null; stage: Stage; chosen: Stage | null; versions: Plan[]; waiting: { id: string; section: string }[]; diagram: { id: string; code: string; format: string } | null; miles: Milestone[]; owner: OwnerView | null; law: { on: boolean; rows: Requirement[]; flags: Flag[]; errands: Errand[] } }

export async function bizView(a: Actor): Promise<BizView> {
  const versions = await planVersions(a), plan = versions.at(-1) ?? null;
  const waiting = (await a.dal.find<{ id: string; proposal: { change: string } }>('approvals', { step: DIRECTION_STEP, status: 'pending' })).map((x) => ({ id: x.id, section: x.proposal.change.match(/"([^"]+)"/)?.[1] ?? '' }));
  let diagram: BizView['diagram'] = null;
  const code = plan?.sections.diagram?.text;
  if (code) {
    const art = await getArtifact(a, code), format = art?.files.map((f) => f.format).find((f) => ['svg', 'png', 'jpeg'].includes(f));
    if (art && format) diagram = { id: art.id, code, format };
  }
  const on = await complianceOn(a), stageNow = await stageOf(a);
  return { plan, stage: await stageOf(a), chosen: await chosenStage(a), versions, waiting, diagram, miles: await milestones(a), owner: stageNow === 'running' ? await ownerView(a) : null, law: { on, rows: on ? await listRequirements(a) : [], flags: on ? await flagsFor(a) : [], errands: on ? await listErrands(a) : [] } };
}

// Paragraphs and "- " lists only.
function prose(text: string): string {
  return text.split(/\n{2,}/).map((blk) => {
    const lines = blk.split('\n').map((l) => l.trim()).filter(Boolean);
    return lines.length && lines.every((l) => /^[-*] /.test(l)) ? `<ul>${lines.map((l) => `<li>${esc(l.slice(2))}</li>`).join('')}</ul>` : `<p>${esc(lines.join(' '))}</p>`;
  }).join('');
}

// "What the law asks": only what a page the helper opened said, with the page and the day it was read. Never a verdict; "confirmed" is a person's word.
function law(c: Ctx, v: BizView): string {
  if (!v.law.on) return '';
  const rows = v.law.rows.map((r) => `<li><strong>${esc(r.country)} · ${esc(r.topic)}</strong> <span class="tag">${esc(t(c.lang, `biz.law.${r.status}`))}</span><br>${esc(r.what)}<br><span class="muted">${esc(t(c.lang, 'biz.law.read', { day: readDay(r.read_on) }))} · <a href="${esc(r.source_url)}" rel="noopener noreferrer">${esc(r.source_url)}</a></span>${r.not_known ? `<br><span class="muted">${esc(t(c.lang, 'biz.law.unknown', { what: r.not_known }))}</span>` : ''}${v.law.flags.filter((f) => f.requirement_id === r.id).map((f) => `<br><span class="tag">${esc(t(c.lang, 'biz.law.flag'))}</span> ${esc(f.why)} <span class="muted">${esc(f.item)}</span>`).join('')}</li>`).join('');
  return `<section class="card" aria-labelledby="b-law"><h2 id="b-law">${esc(t(c.lang, 'biz.law.title'))}</h2>${rows ? `<ul class="list">${rows}</ul>` : `<p class="muted">${esc(t(c.lang, 'biz.law.none'))}</p>`}<p class="muted">${esc(t(c.lang, 'biz.law.note'))}</p></section>`;
}

// "Things only you can do": each errand is a short list of steps. A step rests on a page a helper opened (shown with the day it was read), or says which professional to ask. A tick is the person's word, never the platform's.
function errands(c: Ctx, v: BizView): string {
  if (!v.law.on) return '';
  const step = (e: Errand, x: Errand['steps'][number], i: number) => {
    const hid = `<input type="hidden" name="id" value="${esc(e.id)}"><input type="hidden" name="step" value="${i + 1}">`;
    const b = (to: string, key: string) => btn(c, key, '/mybusiness/errand/step', '', `${hid}<input type="hidden" name="to" value="${to}">`);
    const from = x.kind === 'professional' ? `<span class="tag">${esc(t(c.lang, 'biz.errand.pro', { who: x.who ?? '' }))}</span> <span class="muted">${esc(x.reason ?? '')}</span>` : '';
    const doc = !x.source_url && x.source_ref ? ` <span class="muted">${esc(t(c.lang, 'biz.law.read', { day: x.read_on ?? '' }))} · ${esc(t(c.lang, 'biz.errand.doc'))} ${esc(x.source_ref)}</span>` : '';
    const age = ageDays(x), warn = [broadSource(x.source_url) ? t(c.lang, 'biz.errand.broad') : '', age !== null && age > STALE_DAYS ? t(c.lang, 'biz.errand.stale', { n: age }) : ''].filter(Boolean).join(' ');
    const warnHtml = warn && x.status !== 'done' && x.status !== 'not_needed' ? ` <span class="tag">${esc(warn)}</span>` : '';
    const page = x.source_url ? ` <span class="muted">${esc(t(c.lang, 'biz.law.read', { day: x.read_on ?? '' }))} · <a href="${esc(x.source_url)}" rel="noopener noreferrer">${esc(t(c.lang, 'biz.law.page'))}</a></span>` : '';
    return `<li><span class="tag">${esc(t(c.lang, `biz.errand.${x.status}`))}</span> ${esc(x.text)} ${from}${page}${doc}${warnHtml}${x.prepared ? `<br><span class="muted">${esc(t(c.lang, 'biz.errand.prepared'))} ${esc(x.prepared)}</span>` : ''}${x.status === 'todo' || x.status === 'stuck' ? `<div class="actions">${b('done', 'biz.errand.doneBtn')}${x.status === 'todo' ? b('stuck', 'biz.errand.stuckBtn') : ''}${b('not_needed', 'biz.errand.skipBtn')}</div>` : b('todo', 'biz.errand.undoBtn')}</li>`;
  };
  const rows = v.law.errands.map((e) => `<li><strong>${esc(e.country)} · ${esc(e.title)}</strong><br>${esc(e.why)}<ol class="list">${e.steps.map((x, i) => step(e, x, i)).join('')}</ol>${e.not_known ? `<p class="muted">${esc(t(c.lang, 'biz.errand.notKnown'))} ${esc(e.not_known)}</p>` : ''}</li>`).join('');
  return `<section class="card" aria-labelledby="b-errands"><h2 id="b-errands">${esc(t(c.lang, 'biz.errand.title'))}</h2>${rows ? `<ul class="list">${rows}</ul>` : `<p class="muted">${esc(t(c.lang, 'biz.errand.none'))}</p>`}<p class="muted">${esc(t(c.lang, 'biz.errand.note'))}</p></section>`;
}

function miles(c: Ctx, v: BizView): string {
  if (v.stage !== 'running') return v.stage === 'plan' ? `<section class="card"><p>${esc(t(c.lang, 'biz.runHint'))}</p>${btn(c, 'biz.run', '/mybusiness/run', 'primary')}</section>` : '';
  return `<section class="card" aria-labelledby="b-miles"><h2 id="b-miles">${esc(t(c.lang, 'biz.miles.title'))}</h2><ul class="list">${v.miles.map((m) => `<li>${m.at ? '&#10003; ' : ''}<strong>${esc(t(c.lang, `biz.miles.${m.id}`))}</strong> <span class="muted">${m.at ? esc(when(c, m.at)) : esc(t(c.lang, 'biz.miles.notYet'))}</span></li>`).join('')}</ul><p class="muted">${esc(t(c.lang, 'biz.miles.note'))}</p></section>`;
}

export function myBusinessPage(c: Ctx, v: BizView): string {
  const head = `<h1>${esc(t(c.lang, 'biz.title'))}</h1><p class="muted">${esc(t(c.lang, 'biz.intro'))}</p><p class="muted">${esc(t(c.lang, `biz.stage.${v.stage}`))}</p>`;
  if (!v.plan) return page(c, t(c.lang, 'biz.title'), `<div data-live-zone="mybusiness" data-live-topics="mybusiness,inbox">${head}${v.chosen ? `<p>${esc(t(c.lang, 'biz.started'))}</p><p><a class="btn primary" href="/chat">${esc(t(c.lang, 'biz.start'))}</a></p>${errands(c, v)}${law(c, v)}</div>` : `<p>${esc(t(c.lang, 'biz.empty'))}</p><div class="actions">${btn(c, 'biz.startIdea', '/mybusiness/start', 'primary', '<input type="hidden" name="mode" value="ideation">')} ${btn(c, 'biz.startHave', '/mybusiness/start', '', '<input type="hidden" name="mode" value="plan">')}</div>${errands(c, v)}${law(c, v)}</div>`}`, 'mybusiness');
  const p = v.plan;
  const choose = v.stage === 'ideation' ? `<div class="banner" role="status"><p>${esc(t(c.lang, 'biz.chooseHint'))}</p>${btn(c, 'biz.chosen', '/mybusiness/stage', 'primary')}</div>` : '';
  const waiting = v.waiting.length ? `<div class="banner" role="status"><p>${esc(t(c.lang, 'biz.waiting'))}${v.waiting.map((w) => ` · <strong>${esc(w.section)}</strong>`).join('')} <a class="btn" href="/inbox">${esc(t(c.lang, 'biz.review'))}</a></p></div>` : '';
  const card = (k: SectionKey) => {
    if (k === 'diagram') return '';
    const s = p.sections[k], dir = SECTIONS[k].direction, unverified = dir && s && !s.sources.some((x) => !x.startsWith('chat_message:'));
    return `<section class="card" aria-labelledby="b-${k}"><h2 id="b-${k}">${esc(t(c.lang, `biz.s.${k}`))}${dir ? ` <span class="tag">${esc(t(c.lang, 'biz.direction'))}</span>` : ''}${unverified ? ` <span class="tag">${esc(t(c.lang, 'biz.unverified'))}</span>` : ''}</h2>`
      + (s ? `${prose(s.text)}<p class="muted">${esc(t(c.lang, 'biz.changed', { when: when(c, s.at) }))} · ${esc(t(c.lang, 'biz.rests', { n: s.sources.length }))}</p>` : `<p class="muted">${esc(t(c.lang, 'biz.notYet'))}</p>`)
      + (dir && s ? `<p class="muted">${esc(t(c.lang, 'biz.directionHint'))}</p>` : '') + '</section>';
  };
  const diagram = v.diagram ? `<section class="card" aria-labelledby="b-diagram"><h2 id="b-diagram">${esc(t(c.lang, 'biz.s.diagram'))}</h2><a href="/artifacts/${esc(v.diagram.id)}"><img class="biz-diagram" src="/artifacts/${esc(v.diagram.id)}/file/${esc(v.diagram.format)}" alt="${esc(t(c.lang, 'biz.s.diagram'))} ${esc(v.diagram.code)}"></a></section>` : '';
  const history = `<details><summary>${esc(t(c.lang, 'biz.history', { n: v.versions.length }))}</summary><ol class="list" reversed>${[...v.versions].reverse().slice(0, 30).map((x) => {
    const k = x.changed, s = k ? x.sections[k] : undefined;
    return `<li>${esc(t(c.lang, 'biz.version', { v: x.v, what: k ? t(c.lang, `biz.s.${k}`) : '' }))}${s ? ` <span class="muted">${esc(when(c, s.at))}${x.why ? ` · ${esc(x.why)}` : ''}</span>` : ''}</li>`;
  }).join('')}</ol></details>`;
  return page(c, t(c.lang, 'biz.title'), `<div data-live-zone="mybusiness" data-live-topics="mybusiness,inbox">${head}${choose}${miles(c, v)}${v.owner ? ownerHtml(c, v.owner) : ''}${waiting}${SECTION_KEYS.map(card).join('')}${diagram}${errands(c, v)}${law(c, v)}${history}</div>`, 'mybusiness');
}
