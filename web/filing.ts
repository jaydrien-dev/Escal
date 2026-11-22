import { KINDS, type FilingView, type MonthView, type Node } from '../agents/filing.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';
import { emptyState } from './polish.ts';

// The filing page (founder, 13 Nov 2026): everything the business has made or kept, each with its one code, in one tree, kept by the Admin helper. The tree IS the
// diagram: folders open and close, each code sits where it is kept. Two downloads so the business can always take its filing away with it.
const count = (n: Node): number => n.entries.length + n.children.reduce((s, c) => s + count(c), 0);
const entry = (e: Node['entries'][number]) => `<li class="filed"><strong class="code">${esc(e.code)}</strong> <span>${esc(e.title)}</span> <span class="muted">${esc(KINDS[e.kind]?.one ?? e.kind)}</span></li>`;
const branch = (n: Node, open: boolean): string =>
  `<li><details${open ? ' open' : ''}><summary>${esc(n.name)} <span class="muted">(${count(n)})</span></summary><ul class="tree">${n.children.map((c) => branch(c, false)).join('')}${n.entries.map(entry).join('')}</ul></details></li>`;

// The month's pack: what was filed in one month, by kind, then the tree, and the spreadsheet.
export function monthPage(c: Ctx, v: MonthView): string {
  const body = `<p><a href="/filing">${esc(t(c.lang, 'filing.title'))}</a></p><h1>${esc(t(c.lang, 'filing.month.title', { m: v.month }))}</h1>`
    + (v.entries.length
      ? `<p>${esc(t(c.lang, 'filing.month.line', { n: v.total, m: v.month }))}</p><ul class="list">${v.byKind.map((k) => `<li>${esc(k.label)}: <strong>${k.n}</strong></li>`).join('')}</ul><ul class="tree root">${branch(v.tree, true)}</ul>`
        + `<p class="actions"><a class="btn primary" href="/filing/month.csv?m=${esc(v.month)}">${esc(t(c.lang, 'filing.month.csv'))}</a></p>`
      : `<p class="muted">${esc(t(c.lang, 'filing.month.none', { m: v.month }))}</p>`);
  return page(c, t(c.lang, 'filing.month.title', { m: v.month }), body, 'settings');
}

/** The tree of everything filed, for the Browse view of the Memory page. */
export const filingTreeHtml = (v: FilingView): string => `<ul class="tree root">${branch(v.tree, true)}</ul>`;

export function filingPage(c: Ctx, v: FilingView): string {
  const body = `<h1>${esc(t(c.lang, 'filing.title'))}</h1><p>${esc(t(c.lang, 'filing.intro'))}</p>`
    + `<form method="get" action="/filing" class="inline"><label class="sr" for="fq">${esc(t(c.lang, 'filing.search'))}</label><input id="fq" type="search" name="q" value="${esc(v.q)}" maxlength="100" placeholder="${esc(t(c.lang, 'filing.search'))}"> <button>${esc(t(c.lang, 'filing.find'))}</button></form>`
    + `<p class="muted">${esc(t(c.lang, 'filing.count', { n: v.total }))}</p>`
    + (v.entries.length ? `<ul class="tree root">${branch(v.tree, true)}</ul>` : emptyState(c, 'filing.empty', '/chat', 'filing.start'))
    + `<p class="actions"><a class="btn" href="/filing/export.csv">${esc(t(c.lang, 'filing.csv'))}</a> <a class="btn" href="/filing/export.json">${esc(t(c.lang, 'filing.json'))}</a></p>`;
  return page(c, t(c.lang, 'filing.title'), body, 'settings');
}
