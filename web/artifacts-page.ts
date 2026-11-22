import { AGENTS } from '../agents/capabilities.ts';
import type { ArtifactRow } from '../artifacts/artifacts.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';
import { emptyState } from './polish.ts';

// The Artifacts page (founder, 16 Nov 2026): everything the helpers have drawn or written, to look at, download in any format it was made in, and refer to by its code in a chat or a later job.
export interface ArtifactView { id: string; code: string | null; kind: 'diagram' | 'document'; title: string; summary: string | null; formats: string[]; by: string; at: string; thread: string | null; note: string | null; source: string; lang: string }
export interface ArtifactsView { rows: ArtifactView[]; kind: string; q: string; total: number }

export const artifactView = (x: ArtifactRow & { code?: string | null }, codes: Map<string, string>): ArtifactView => ({
  id: x.id, code: x.code ?? codes.get(`artifact:${x.id}`) ?? null, kind: x.kind, title: x.title, summary: x.summary, formats: x.files.map((f) => f.format), by: x.made_by, at: new Date(x.created_at).toISOString().slice(0, 10), thread: x.thread_id, note: x.note, source: x.source, lang: x.source_lang,
});
const maker = (c: Ctx, by: string) => { const a = by.startsWith('agent:') ? by.slice(6) : ''; return (AGENTS as readonly string[]).includes(a) ? t(c.lang, `helper.name.${a}`) : t(c.lang, 'art.person'); };
const preview = (x: ArtifactView) => (['png', 'jpeg', 'svg'].find((f) => x.formats.includes(f)));
const KINDS = ['', 'diagram', 'document'];

export function artifactsPage(c: Ctx, v: ArtifactsView): string {
  const chip = (k: string) => `<a class="mchip${v.kind === k ? ' on' : ''}" href="/artifacts?${new URLSearchParams({ ...(k && { kind: k }), ...(v.q && { q: v.q }) })}"${v.kind === k ? ' aria-current="true"' : ''}>${esc(t(c.lang, k ? `art.kind.${k}` : 'art.all'))}</a>`;
  const card = (x: ArtifactView) => {
    const p = preview(x);
    return `<li class="art"><a class="art-thumb" href="/artifacts/${x.id}" aria-label="${esc(x.title)}">${p ? `<img src="/artifacts/${x.id}/file/${p}" alt="" loading="lazy">` : `<span class="art-doc" aria-hidden="true">${esc(t(c.lang, `art.kind.${x.kind}`))}</span>`}</a>`
      + `<div><h2><a href="/artifacts/${x.id}">${esc(x.title)}</a></h2><p class="muted">${x.code ? `<strong class="code">${esc(x.code)}</strong> · ` : ''}${esc(t(c.lang, `art.kind.${x.kind}`))} · ${esc(maker(c, x.by))} · ${esc(x.at)}</p>`
      + `<p class="actions">${x.formats.map((f) => `<a class="btn" href="/artifacts/${x.id}/file/${f}">${esc(f.toUpperCase())}</a>`).join(' ')}</p></div></li>`;
  };
  const body = `<h1>${esc(t(c.lang, 'art.title'))}</h1><p class="muted">${esc(t(c.lang, 'art.intro'))}</p>`
    + `<form method="get" action="/artifacts" class="searchbox" role="search">${v.kind ? `<input type="hidden" name="kind" value="${esc(v.kind)}">` : ''}<label class="sr" for="aq">${esc(t(c.lang, 'art.search'))}</label><input id="aq" type="search" name="q" value="${esc(v.q)}" maxlength="100" placeholder="${esc(t(c.lang, 'art.search'))}"><button class="primary">${esc(t(c.lang, 'mem.searchButton'))}</button></form>`
    + `<p class="mchips">${KINDS.map(chip).join(' ')}</p>`
    + (v.rows.length ? `<ul class="art-list">${v.rows.map(card).join('')}</ul>` : v.total ? `<p class="muted" role="status">${esc(t(c.lang, 'mem.nothing'))}</p>` : emptyState(c, 'art.empty', '/chat', 'art.start'));
  return page(c, t(c.lang, 'art.title'), body, 'artifacts');
}

export function artifactPage(c: Ctx, x: ArtifactView): string {
  const p = preview(x), ref = x.code ?? x.id;
  const body = `<p><a href="/artifacts">${esc(t(c.lang, 'art.back'))}</a></p><h1>${esc(x.title)}</h1>`
    + `<p class="muted">${x.code ? `<strong class="code">${esc(x.code)}</strong> · ` : ''}${esc(t(c.lang, `art.kind.${x.kind}`))} · ${esc(maker(c, x.by))} · ${esc(x.at)}${x.thread ? ` · <a href="/chat/t/${x.thread}">${esc(t(c.lang, 'art.fromChat'))}</a>` : ''}</p>`
    + (x.summary ? `<p>${esc(x.summary)}</p>` : '') + (x.note ? `<p class="banner" role="status">${esc(x.note)}</p>` : '')
    + (p ? `<p class="art-big"><img src="/artifacts/${x.id}/file/${p}" alt="${esc(x.summary ?? x.title)}"></p>` : x.formats.includes('html') ? `<iframe class="art-frame" sandbox src="/artifacts/${x.id}/file/html" title="${esc(x.title)}"></iframe>` : '')
    + `<h2>${esc(t(c.lang, 'art.download'))}</h2><p class="actions">${x.formats.map((f) => `<a class="btn" href="/artifacts/${x.id}/file/${f}">${esc(f.toUpperCase())}</a>`).join(' ') || esc(t(c.lang, 'art.none'))}</p>`
    + `<h2>${esc(t(c.lang, 'art.use'))}</h2><p class="muted">${esc(t(c.lang, 'art.useHint', { code: ref }))}</p><p><code>![${esc(x.title)}](artifact:${esc(ref)})</code></p>`
    + `<details><summary>${esc(t(c.lang, 'art.source', { lang: x.lang }))}</summary><pre class="art-src">${esc(x.source)}</pre></details>`;
  return page(c, x.title, body, 'artifacts');
}
