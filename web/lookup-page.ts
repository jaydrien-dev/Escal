import { SOURCES, type Answer, type Block, type Cell } from '../memory/lookup.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// How a search result is shown (founder, 16 Nov 2026): the display follows the shape of what was found, picked by code and never by the AI. Numbers for an overview, a table for prices and
// quotes, a card for a client or supplier, a list for facts and filed items. Every row shows its filing code where it has one.
const word = (c: Ctx, s: string) => (/^(lookup|trust|mem)\./.test(s) ? t(c.lang, s) : s); // a name from the page strings, or a value from a record
const cell = (c: Ctx, x: Cell, isCode: boolean) => {
  const text = typeof x === 'string' ? x : x.text, inner = isCode && text ? `<strong class="code">${esc(text)}</strong>` : esc(word(c, text));
  return typeof x === 'string' ? inner : `<a href="${esc(x.href)}">${inner}</a>`;
};

function block(c: Ctx, b: Block, fix: (id: string) => string): string {
  const head = `<h2>${esc(t(c.lang, b.title))}</h2>`;
  if (b.type === 'numbers') return `${head}<ul class="stats">${b.items.map((i) => `<li><a class="stat" href="${esc(i.href)}"><strong>${i.value}</strong><span>${esc(t(c.lang, i.label))}</span></a></li>`).join('')}</ul>`;
  if (b.type === 'table') {
    const codeAt = b.columns.indexOf('lookup.c.code');
    return `${head}<div class="table-wrap"><table class="grid"><thead><tr>${b.columns.map((k) => `<th scope="col">${esc(t(c.lang, k))}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((x, i) => `<td>${cell(c, x, i === codeAt || (codeAt < 0 && i === 0 && /^[A-Z]{1,4}-/.test(typeof x === 'string' ? x : x.text)))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  if (b.type === 'card') {
    return `<section class="card">${b.href ? `<h2><a href="${esc(b.href)}">${esc(b.title)}</a></h2>` : `<h2>${esc(b.title)}</h2>`}<dl class="facts">${b.facts.map(([k, v]) => `<div><dt>${esc(t(c.lang, k))}</dt><dd>${esc(word(c, v))}</dd></div>`).join('')}</dl>`
      + `<p class="actions">${b.links.map((l) => `<a class="btn" href="${esc(l.href)}">${esc(t(c.lang, l.text))}</a>`).join(' ')}</p></section>`;
  }
  return `${head}<ul class="list">${b.rows.map((r) => `<li class="filed">${r.code ? `<strong class="code">${esc(r.code)}</strong> ` : ''}${r.href ? `<a href="${esc(r.href)}">${esc(r.text)}</a>` : `<span>${esc(r.text)}</span>`} <span class="muted">${esc(word(c, r.meta))}</span>${r.itemId ? fix(r.itemId) : ''}</li>`).join('')}</ul>`;
}

export const blocksHtml = (c: Ctx, a: Answer, fix: (id: string) => string): string => a.blocks.map((b) => block(c, b, fix)).join('');

/** The search box in the middle, the places to look in, and the three views of this one page. */
export function searchHeader(c: Ctx, o: { q: string; plain: boolean; kinds: string[]; view: string; understood: string }): string {
  const chip = (href: string, label: string, on: boolean) => `<a class="mchip${on ? ' on' : ''}" href="${esc(href)}"${on ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
  const base = (kinds: string[]) => `/memory?${new URLSearchParams({ ...(o.q && { q: o.q }), ...(o.plain && { plain: '1' }), ...(kinds.length && { kinds: kinds.join(',') }) })}`;
  const views = `<nav class="views" aria-label="${esc(t(c.lang, 'mem.title'))}">${['search', 'browse', 'privacy'].map((v) => `<a href="/memory?view=${v}"${o.view === v ? ' aria-current="page"' : ''}>${esc(t(c.lang, `mem.view.${v}`))}</a>`).join('')}</nav>`;
  if (o.view !== 'search') return views; // Browse has its own filters and Privacy needs none
  return views + `<form method="get" action="/memory" class="searchbox" role="search"><input type="hidden" name="view" value="search">`
    + `<label class="sr" for="mq">${esc(t(c.lang, 'mem.ask'))}</label><input id="mq" type="search" name="q" value="${esc(o.q)}" maxlength="200" placeholder="${esc(t(c.lang, 'mem.ask'))}" autofocus>`
    + `<button class="primary">${esc(t(c.lang, 'mem.searchButton'))}</button>`
    + `<label class="plain"><input type="checkbox" name="plain" value="1"${o.plain ? ' checked' : ''}> ${esc(t(c.lang, 'mem.plain'))}</label>`
    + (o.kinds.length ? `<input type="hidden" name="kinds" value="${esc(o.kinds.join(','))}">` : '') + `</form>`
    + `<p class="mchips"><span class="muted">${esc(t(c.lang, 'mem.kinds'))}</span> ${SOURCES.map((k) => chip(base(o.kinds.includes(k) ? o.kinds.filter((x) => x !== k) : [...o.kinds, k]), t(c.lang, `lookup.n.${k}`), o.kinds.includes(k))).join(' ')}${o.kinds.length ? ` ${chip(base([]), t(c.lang, 'mem.clear'), false)}` : ''}</p>`
    + (o.understood ? `<p class="muted" role="status">${esc(t(c.lang, 'mem.understood'))} ${esc(o.understood)}</p>` : '')
    + '';
}
