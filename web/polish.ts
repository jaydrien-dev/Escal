import { icon } from './icons.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';
import { notifications } from './notifications.ts';

// Small shared pieces for a calm screen (founder, 15 Nov 2026: "clean, not cluttery; small icons, or something that appears when needed"). Nothing here is shown until it is useful:
// a thumbnail is a few pixels wide, an empty state is one line and one button, the top tools are two small icons, and the search box opens only when its icon is pressed.

/** A tiny picture of a page of text (the preview itself, shrunk), so a person can tell one waiting item from another at a glance. Decorative: the words are always next to it. */
export const thumb = (text: string) => `<span class="thumb" aria-hidden="true"><i>${esc(text.replace(/\s+\n/g, '\n').slice(0, 420))}</i></span>`;

/** An empty place says what comes next and gives one button for it. */
export const emptyState = (c: Ctx, textKey: string, href: string, buttonKey: string) =>
  `<div class="empty"><p class="muted">${esc(t(c.lang, textKey))}</p><a class="btn" href="${esc(href)}">${esc(t(c.lang, buttonKey))}</a></div>`;

/** A small round icon button (a link). `label` is the words for a screen reader and for the tooltip. */
export const iconLink = (c: Ctx, name: string, href: string, labelKey: string, cls = '') => `<a class="tool ${cls}" href="${esc(href)}" aria-label="${esc(t(c.lang, labelKey))}" title="${esc(t(c.lang, labelKey))}">${icon(name)}</a>`;

/** The top bar's right side: a search bar, the notifications bell, help (only when the business set an address) and the account. */
export function topTools(c: Ctx): string {
  const help = process.env.SUPPORT_EMAIL ? iconLink(c, 'help', `mailto:${process.env.SUPPORT_EMAIL}`, 'tools.help') : '';
  return `<div class="tools"><form class="topsearch" method="get" action="/search" role="search"><label class="sr" for="gq">${esc(t(c.lang, 'tools.search'))}</label>${icon('search')}<input id="gq" type="search" name="q" maxlength="100" placeholder="${esc(t(c.lang, 'tools.searchHint'))}" required></form>`
    + `${notifications(c, c.notes ?? [])}${help}${iconLink(c, 'user', '/settings', 'tools.account')}</div>`;
}
