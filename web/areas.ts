import type { Actor } from '../accounts/accounts.ts';
import { teamThread } from '../chat/chat.ts';
import { complianceOn } from '../compliance/requirements.ts';
import { listErrands } from '../compliance/errands.ts';
import { keysSet } from '../marketing/connections.ts';
import { teamBoard, TEAM_SCRIPT, teamData } from './clients.ts';
import { t } from './i18n.ts';
import { esc, page, when, type Ctx } from './pages.ts';

// Marketing, Money and Admin (founder, 24 Nov 2026): the three places for the business's own work that is not about one client. Each has the same top as Clients (its helpers as cards, still or pulsing, click to talk, a log)
// and then what that area produces. Everything is read from records. They stay locked, like Clients, until My business is complete.
export type Area = 'marketing' | 'money' | 'admin';
export const AREAS: Area[] = ['marketing', 'money', 'admin'];
const HELPERS: Record<Area, string[]> = { marketing: ['marketing'], money: ['accounting'], admin: ['admin', 'secretary'] };
const CHANNELS = ['facebook_post', 'google_business_post', 'google_search_ad'] as const;
const short = (s: string, n: number) => { const x = s.replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1).trimEnd()}…` : x; };

/** The top of an area page: the title, its helper cards and the log, with the bar that opens when a card is clicked. The scripts come with it. */
export async function areaHead(a: Actor, c: Ctx, area: Area, voice: boolean): Promise<string> {
  const th = await teamThread(a), data = await teamData(a, c, th);
  return `<section class="cl-main area-top" data-flow="/chat/t/${esc(th)}/flow"><header class="cl-head"><h1>${esc(t(c.lang, `tab.${area}`))}</h1></header><p class="muted">${esc(t(c.lang, `area.${area}.hint`))}</p>${teamBoard(c, `/chat/t/${th}`, data, voice, '', HELPERS[area])}</section><script>${TEAM_SCRIPT}</script>`;
}

type Out = { id: string; content: Record<string, unknown>; approval_id: string | null; created_at: Date | string };
const list = (items: string[], empty: string) => (items.length ? `<ul class="list">${items.join('')}</ul>` : `<p class="muted">${esc(empty)}</p>`);

export async function marketingBody(a: Actor, c: Ctx): Promise<string> {
  const L = (k: string, v?: Record<string, string | number>) => esc(t(c.lang, k, v));
  const outs = await a.dal.find<Out & { kind: string }>('agent_outputs');
  const events = new Map(outs.filter((o) => o.kind === 'post_event').map((o) => [String(o.content.post_id), o.content as { status?: string; reason?: string | null }]));
  const approvals = new Map((await a.dal.find<{ id: string; status: string }>('approvals', { step: 'post_draft' })).map((x) => [x.id, x.status]));
  const state = (o: Out) => { const ap = o.approval_id ? approvals.get(o.approval_id) : undefined, ev = events.get(o.id); return ev?.status === 'published' ? 'published' : ev?.status === 'for_a_person' ? 'for_a_person' : ap === 'rejected' ? 'rejected' : ap === 'approved' ? 'approved' : 'waiting'; };
  const posts = outs.filter((o) => o.kind === 'post_draft').sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at)).slice(0, 15)
    .map((o) => { const s = state(o), body = String((o.content as { body?: string; headlines?: string[] }).body ?? (o.content as { headlines?: string[] }).headlines?.[0] ?? ''); return `<li><span class="tag">${L(`mk.state.${s}`)}</span> <strong>${esc(String(o.content.channel ?? '').replace(/_/g, ' '))}</strong> <span class="muted">${esc(when(c, o.created_at))}</span><br>${esc(short(body, 200))}${s === 'waiting' ? ` <a class="btn" href="/inbox">${L('mk.review')}</a>` : ''}</li>`; });
  const docs = outs.filter((o) => o.kind === 'marketing_doc').sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at)).slice(0, 10).map((o) => `<li><strong>${esc(String(o.content.title ?? o.content.doc ?? ''))}</strong> <span class="muted">${esc(when(c, o.created_at))}</span></li>`);
  const chans = CHANNELS.map((k) => `<li>${esc(k.replace(/_/g, ' '))}: <strong>${L(keysSet(k) ? 'mk.chan.on' : 'mk.chan.off')}</strong></li>`);
  return `<section class="card"><h2>${L('mk.posts')}</h2>${list(posts, t(c.lang, 'mk.postsNone'))}</section><section class="card"><h2>${L('mk.docs')}</h2>${list(docs, t(c.lang, 'mk.docsNone'))}</section><section class="card"><h2>${L('mk.channels')}</h2><ul class="list">${chans.join('')}</ul><p class="muted">${L('mk.channelsNote')}</p></section>`;
}

export async function adminBody(a: Actor, c: Ctx): Promise<string> {
  const L = (k: string) => esc(t(c.lang, k));
  const docs = (await a.dal.find<{ id: string; filename: string | null; type: string; received_at: Date | string; processing: string }>('source_documents')).filter((d) => d.processing !== 'duplicate').sort((x, y) => +new Date(y.received_at) - +new Date(x.received_at)).slice(0, 10).map((d) => `<li>${esc(d.filename ?? d.type)} <span class="muted">${esc(when(c, d.received_at))}</span></li>`);
  const acts = (await a.dal.find<{ task: string; owner_said: string | null; due_on: Date | string | null; status: string }>('meeting_actions')).filter((x) => x.status === 'open').slice(0, 10).map((x) => `<li>${esc(short(x.task, 140))}${x.owner_said ? ` <span class="muted">${esc(x.owner_said)}</span>` : ''}${x.due_on ? ` <span class="tag">${esc(String(x.due_on).slice(0, 10))}</span>` : ''}</li>`);
  const errands = (await complianceOn(a)) ? (await listErrands(a)).slice(0, 8).map((e) => `<li><strong>${esc(e.title)}</strong> <span class="muted">${esc(short(e.why, 120))}</span></li>`) : [];
  const arts = (await a.dal.find<{ id: string; title: string; kind: string; created_at: Date | string }>('artifacts')).sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at)).slice(0, 8).map((x) => `<li><a href="/artifacts/${esc(x.id)}">${esc(x.title)}</a> <span class="muted">${esc(x.kind)}</span></li>`);
  return `<section class="card"><h2>${L('ad.actions')}</h2>${list(acts, t(c.lang, 'ad.actionsNone'))}</section>`
    + `<section class="card"><h2>${L('ad.errands')}</h2>${list(errands, t(c.lang, 'ad.errandsNone'))}<p><a href="/mybusiness">${L('ad.errandsMore')}</a></p></section>`
    + `<section class="card"><h2>${L('ad.docs')}</h2>${list(docs, t(c.lang, 'ad.docsNone'))}<p><a href="/memory">${L('ad.docsMore')}</a></p></section>`
    + `<section class="card"><h2>${L('ad.made')}</h2>${list(arts, t(c.lang, 'ad.madeNone'))}<p><a href="/artifacts">${L('ad.madeMore')}</a></p></section>`;
}

/** Marketing and Admin pages. (Money reuses the Money page itself, web/money.ts, with the same top.) */
export async function areaPage(a: Actor, c: Ctx, area: 'marketing' | 'admin', voice: boolean): Promise<string> {
  return page(c, t(c.lang, `tab.${area}`), `${await areaHead(a, c, area, voice)}<div class="area-grid">${area === 'marketing' ? await marketingBody(a, c) : await adminBody(a, c)}</div>`, area);
}
