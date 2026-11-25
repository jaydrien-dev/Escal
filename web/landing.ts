import type { Plan } from '../plan/plan.ts';
import { gist } from './canvas.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// The picture on My business (founder, 24 Nov 2026): the landing page of the business's website, drawn from the plan the moment there is something to show and kept current as the plan fills in. It is made by code from the plan's
// own words (escaped, never run as markup) and it is a draft only: nothing is published. A part that is not written yet shows as a grey placeholder, so the page visibly grows as the owner talks to the Admin.
export function landingPreview(c: Ctx, plan: Plan | null): string {
  const s = plan?.sections ?? {}, text = (k: keyof typeof s, n: number) => gist(s[k]?.text, n);
  const part = (k: keyof typeof s, label: string, n = 120) => { const x = text(k, n); return `<div class="lp-col${x ? '' : ' empty'}"><h4>${esc(t(c.lang, label))}</h4><p>${x ? esc(x) : esc(t(c.lang, 'bz.lp.soon'))}</p></div>`; };
  const head = text('summary', 90), sub = text('offer', 140), brand = head ? head.split(/[\s,.:;]+/).filter(Boolean).slice(0, 2).join(' ') : t(c.lang, 'bz.lp.brand');
  return `<div class="lp" role="img" aria-label="${esc(t(c.lang, 'bz.lp.alt'))}"><div class="lp-bar"><i></i><i></i><i></i><em>${esc(t(c.lang, 'bz.lp.address'))}</em></div><div class="lp-page">`
    + `<div class="lp-nav"><strong>${esc(brand)}</strong><span>${esc(t(c.lang, 'bz.lp.nav1'))}</span><span>${esc(t(c.lang, 'bz.lp.nav2'))}</span><span class="lp-btn small">${esc(t(c.lang, 'bz.lp.cta'))}</span></div>`
    + `<div class="lp-hero${head ? '' : ' empty'}"><h3>${head ? esc(head) : esc(t(c.lang, 'bz.lp.headline'))}</h3><p>${sub ? esc(sub) : esc(t(c.lang, 'bz.lp.soon'))}</p><span class="lp-btn">${esc(t(c.lang, 'bz.lp.cta'))}</span></div>`
    + `<div class="lp-cols">${part('customers', 'bz.flow.customers')}${part('problem', 'bz.flow.problem')}${part('offer', 'bz.lp.get')}</div>`
    + `<div class="lp-cols one">${part('earns', 'bz.lp.price', 160)}</div></div></div><p class="muted lp-note">${esc(t(c.lang, 'bz.lp.note'))}</p>`;
}
