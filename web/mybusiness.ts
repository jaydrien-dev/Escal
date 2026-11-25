import type { Actor } from '../accounts/accounts.ts';
import { getArtifact } from '../artifacts/artifacts.ts';
import { milestones, type Milestone } from '../plan/milestones.ts';
import { ownerHtml, ownerView, type OwnerView } from './owner.ts';
import { ageDays, broadSource, listErrands, STALE_DAYS, type Errand } from '../compliance/errands.ts';
import { complianceOn, flagsFor, listRequirements, readDay, type Flag, type Requirement } from '../compliance/requirements.ts';
import { chosenStage, DIRECTION_STEP, planVersions, SECTIONS, stageOf, type Plan, type SectionKey, type Stage } from '../plan/plan.ts';
import { t } from './i18n.ts';
import { esc, page, when, type Ctx } from './pages.ts';
import { btn } from './tab-pages.ts';
import { orgTabs } from './org.ts';
import { richText } from './rich.ts';
import { flowOf } from './flow.ts';
import { BIZ_SCRIPT, gist, ribbon } from './canvas.ts';
import { landingPreview } from './landing.ts';
import { icon } from './icons.ts';
import { bizThreadId, ideaMode } from '../plan/plan.ts';
import { messages } from '../chat/chat.ts';

// "My business" (founder, 17 Nov 2026): the plan the Admin helper keeps from everything said in the chat, clear and short, always current. It is only ever read here: it changes through the chat, and a change of direction
// only after the team has judged it and the person has said "Do it" (plan/plan.ts). Plain text is drawn as paragraphs and lists; nothing the helpers wrote is ever run as markup.
export interface BizView { working?: { agent: string; kind: string; detail: string }[]; mode?: 'ideation' | 'surprise' | 'plan' | null; chat?: { id: string; msgs: { you: boolean; text: string }[] } | null; plan: Plan | null; stage: Stage; chosen: Stage | null; versions: Plan[]; waiting: { id: string; section: string }[]; diagram: { id: string; code: string; format: string } | null; miles: Milestone[]; owner: OwnerView | null; law: { on: boolean; rows: Requirement[]; flags: Flag[]; errands: Errand[] } }

export async function bizView(a: Actor): Promise<BizView> {
  const versions = await planVersions(a), plan = versions.at(-1) ?? null;
  const waiting = (await a.dal.find<{ id: string; proposal: { change: string } }>('approvals', { step: DIRECTION_STEP, status: 'pending' })).map((x) => ({ id: x.id, section: x.proposal.change.match(/"([^"]+)"/)?.[1] ?? '' }));
  let diagram: BizView['diagram'] = null;
  const code = plan?.sections.diagram?.text;
  if (code) {
    const art = await getArtifact(a, code), format = art?.files.map((f) => f.format).find((f) => ['svg', 'png', 'jpeg'].includes(f));
    if (art && format) diagram = { id: art.id, code, format };
  }
  const tid = await bizThreadId(a);
  const chat = tid ? { id: tid, msgs: (await messages(a, tid)).filter((m) => (m as { label?: string | null }).label !== 'state').slice(-8).map((m) => ({ you: m.role === 'user', text: String(m.content).slice(0, 4000) })) } : null;
  const flow = tid ? await flowOf(a, tid) : null; // who is working on this business's chat right now (a surprise job, for one)
  const working = Object.entries(flow?.actors ?? {}).filter(([, x]) => x.kind !== 'idle' && x.kind !== 'done').map(([agent, x]) => ({ agent, kind: x.kind, detail: x.detail }));
  const on = await complianceOn(a), stageNow = await stageOf(a);
  return { working, mode: await ideaMode(a), chat, plan, stage: await stageOf(a), chosen: await chosenStage(a), versions, waiting, diagram, miles: await milestones(a), owner: stageNow === 'running' ? await ownerView(a) : null, law: { on, rows: on ? await listRequirements(a) : [], flags: on ? await flagsFor(a) : [], errands: on ? await listErrands(a) : [] } };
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

const TILES: SectionKey[] = ['summary', 'customers', 'problem', 'offer', 'earns', 'reach', 'money', 'owner', 'risks', 'next', 'notes'];

// The three ways to start a business (founder, 24 Nov 2026): an idea already, help finding one, or "surprise me" (the Admin picks one, checks it, and the person decides).
const startButtons = (c: Ctx) => `<button name="mode" value="plan">${esc(t(c.lang, 'biz.startHave'))}</button><button name="mode" value="ideation">${esc(t(c.lang, 'biz.startIdea'))}</button><button class="primary" name="mode" value="surprise">${esc(t(c.lang, 'bz.new.surprise'))}</button>`;

export function myBusinessPage(c: Ctx, v: BizView): string {
  const head = `${orgTabs(c, 'mybusiness', !!c.admin)}<div class="bz-head"><h1>${esc(t(c.lang, 'biz.title'))}</h1>${ribbon(c, v.stage)}</div>`;
  if (!v.plan && !v.chosen) return page(c, t(c.lang, 'biz.title'), `<div data-live-zone="mybusiness" data-live-topics="mybusiness,inbox">${head}<p>${esc(t(c.lang, 'biz.empty'))}</p><form class="bz-start" method="post" action="/mybusiness/start">${startButtons(c)}</form><p class="muted">${esc(t(c.lang, 'bz.new.hint'))}</p>${errands(c, v)}${law(c, v)}</div>`, 'mybusiness');
  const p = v.plan;
  const swap = v.stage === 'ideation' && v.chat && v.mode !== 'surprise' ? `<form class="bz-swap" method="post" action="/mybusiness/surprise"><button class="primary">${esc(t(c.lang, 'bz.new.swap'))}</button> <span class="muted">${esc(t(c.lang, 'bz.new.swapHint'))}</span></form>` : '';
  const choose = swap + (v.stage === 'ideation' && p ? `<div class="banner" role="status"><p>${esc(t(c.lang, 'biz.chooseHint'))}</p>${btn(c, 'biz.chosen', '/mybusiness/stage', 'primary')}</div>` : '');
  const waiting = v.waiting.length ? `<div class="banner" role="status"><p>${esc(t(c.lang, 'biz.waiting'))}${v.waiting.map((w) => ` · <strong>${esc(w.section)}</strong>`).join('')} <a class="btn" href="/inbox">${esc(t(c.lang, 'biz.review'))}</a></p></div>` : '';
  const tile = (k: SectionKey) => {
    const s = p?.sections[k], dir = SECTIONS[k].direction, unverified = dir && s && !s.sources.some((x) => !x.startsWith('chat_message:'));
    return `<details class="tile${s ? ' on' : ''}${dir ? ' direction' : ''}"><summary><h2>${esc(t(c.lang, `biz.s.${k}`))}</h2><p class="snip${s ? '' : ' dim'}">${s ? esc(gist(s.text)) : esc(t(c.lang, 'biz.notYet'))}</p></summary>`
      + (s ? `<div class="more">${dir ? `<p><span class="tag">${esc(t(c.lang, 'biz.direction'))}</span>${unverified ? ` <span class="tag">${esc(t(c.lang, 'biz.unverified'))}</span>` : ''}</p>` : ''}${prose(s.text)}<p class="muted">${esc(t(c.lang, 'biz.changed', { when: when(c, s.at) }))} · ${esc(t(c.lang, 'biz.rests', { n: s.sources.length }))}</p>${dir ? `<p class="muted">${esc(t(c.lang, 'biz.directionHint'))}</p>` : ''}</div>` : '') + '</details>';
  };
  const running = v.stage === 'running'; // the overview of a running business comes before the plan
  const flow = `<div class="wide flowcard">${landingPreview(c, p)}</div>`;
  const diagram = v.diagram ? `<div class="wide flowcard"><a href="/artifacts/${esc(v.diagram.id)}"><img class="biz-diagram" src="/artifacts/${esc(v.diagram.id)}/file/${esc(v.diagram.format)}" alt="${esc(t(c.lang, 'biz.s.diagram'))} ${esc(v.diagram.code)}"></a></div>` : '';
  const history = `<details><summary>${esc(t(c.lang, 'biz.history', { n: v.versions.length }))}</summary><ol class="list" reversed>${[...v.versions].reverse().slice(0, 30).map((x) => {
    const k = x.changed, s = k ? x.sections[k] : undefined;
    return `<li>${esc(t(c.lang, 'biz.version', { v: x.v, what: k ? t(c.lang, `biz.s.${k}`) : '' }))}${s ? ` <span class="muted">${esc(when(c, s.at))}${x.why ? ` · ${esc(x.why)}` : ''}</span>` : ''}</li>`;
  }).join('')}</ol></details>`;
  const msgs = (v.chat?.msgs ?? []).map((m) => `<div class="bz-msg${m.you ? ' you' : ''}">${m.you ? esc(m.text) : richText(m.text, `/chat/t/${v.chat!.id}/send?next=/mybusiness`, t(c.lang, 'bz.chat.send'))}</div>`).join('') || `<p class="muted">${esc(t(c.lang, 'bz.chat.empty'))}</p>`;
  const chat = v.chat ? `<aside class="bz-chat" aria-labelledby="bz-chat-h"><h2 id="bz-chat-h">${esc(t(c.lang, 'bz.chat.title'))}</h2><div class="bz-msgs" tabindex="0" data-live-zone="bizchat" data-live-topics="chat">${(v.working ?? []).map((w) => `<p class="bz-work"><i aria-hidden="true"></i> <strong>${esc(t(c.lang, `helper.name.${w.agent === 'strategy' ? 'admin' : w.agent}`))}</strong> ${esc(t(c.lang, `cl.${w.kind}`))}${w.detail ? `: ${esc(w.detail.slice(0, 400))}` : ''}</p>`).join('')}${msgs}</div>`
    + `<p class="muted">${esc(t(c.lang, 'bz.chat.dump'))}</p><form class="bz-send" method="post" enctype="multipart/form-data" action="/chat/t/${esc(v.chat.id)}/send" data-rec="${esc(t(c.lang, 'chat.voiceRec'))}" data-busy="${esc(t(c.lang, 'chat.voiceBusy'))}" data-fail="${esc(t(c.lang, 'chat.voiceFail'))}" data-denied="${esc(t(c.lang, 'chat.voiceDenied'))}" data-novoice="${esc(t(c.lang, 'chat.micSoon'))}"><input type="hidden" name="next" value="/mybusiness"><textarea name="text" rows="3" maxlength="4000" placeholder="${esc(t(c.lang, 'bz.chat.placeholder'))}" aria-label="${esc(t(c.lang, 'bz.chat.placeholder'))}"></textarea>`
    + `<label class="iconbtn bz-attach" title="${esc(t(c.lang, 'bz.chat.attach'))}">${icon('attach')}<span class="sr">${esc(t(c.lang, 'bz.chat.attach'))}</span><input type="file" name="file"></label>`
    + `<button type="button" class="iconbtn bz-mic" aria-pressed="false" title="${esc(t(c.lang, 'bz.chat.mic'))}" aria-label="${esc(t(c.lang, 'bz.chat.mic'))}"${!!process.env.STT_API_KEY?.trim() ? '' : ' disabled aria-disabled="true"'}>${icon('mic')}</button><button class="primary">${esc(t(c.lang, 'bz.chat.send'))}</button><span class="muted bz-file" aria-live="polite"></span></form><p class="muted bz-note" role="status" aria-live="polite"></p><script>${BIZ_SCRIPT}</script></aside>` : '';
  return page(c, t(c.lang, 'biz.title'), `<div class="bz-wrap"><div data-live-zone="mybusiness" data-live-topics="mybusiness,inbox">${head}${choose}${waiting}${!p ? `<p class="muted">${esc(t(c.lang, 'biz.started'))}</p>` : ''}${running ? `${miles(c, v)}${v.owner ? ownerHtml(c, v.owner) : ''}` : ''}<div class="bz-canvas">${flow}${diagram}${TILES.map(tile).join('')}</div>${running ? '' : miles(c, v)}${errands(c, v)}${law(c, v)}${history}</div>${chat}</div>`, 'mybusiness');
}
