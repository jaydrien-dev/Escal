import { requireAdmin, type Actor } from '../accounts/accounts.ts';
import { computerOn } from '../portals/computer.ts';
import { siteAllow, SITE_ALLOWABLE } from '../portals/allow.ts';
import { listPortals, listRecipes, portalsOn, type Portal, type Recipe } from '../portals/portals.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';

// Portals (founder, 13 Nov 2026): the admin page for sites with a login, their recorded recipes and recent jobs; and the small box in the Inbox where a person types a
// one-time code a helper is waiting for. Admin-only except the code box, which any member can use (they are the one holding the phone).
export interface PortalsView {
  on: boolean;
  computerOn: boolean;
  portals: (Portal & { recipes: Recipe[]; allow: string[] })[];
  runs: { id: string; portal: string; goal: string; status: string; how: string; files: number; when: string }[];
}

export async function portalsView(a: Actor): Promise<PortalsView> {
  await requireAdmin(a);
  const [portals, recipes, runs] = [await listPortals(a), await listRecipes(a), await a.dal.find<{ id: string; portal_id: string; goal: string; status: string; how: string; document_ids: string[]; created_at: string }>('portal_runs')];
  const names = new Map(portals.map((p) => [p.id, p.name]));
  return {
    on: await portalsOn(a),
    computerOn: await computerOn(a),
    portals: await Promise.all(portals.map(async (p) => ({ ...p, recipes: recipes.filter((r) => r.portal_id === p.id), allow: await siteAllow(a.dal, p.id) }))),
    runs: runs.sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at)).slice(0, 10).map((r) => ({ id: r.id, portal: names.get(r.portal_id) ?? '?', goal: r.goal, status: r.status, how: r.how, files: (r.document_ids ?? []).length, when: String(r.created_at).slice(0, 16).replace('T', ' ') })),
  };
}

export function portalsPage(c: Ctx, v: PortalsView, flash?: { ok?: string; error?: string }): string {
  const L = (k: string, vars: Record<string, string | number> = {}) => esc(t(c.lang, k, vars));
  const banner = flash?.ok ? `<p class="banner" role="status">${L(flash.ok)}</p>` : flash?.error ? `<p class="banner error" role="alert">${esc(flash.error)}</p>` : '';
  const sw = v.on
    ? `<p>${L('portals.on')}</p><form method="post" action="/settings/portals/switch"><input type="hidden" name="on" value="0"><button>${L('portals.turnOff')}</button></form>`
    : `<p class="banner error">${L('portals.off')}</p><form method="post" action="/settings/portals/switch"><input type="hidden" name="on" value="1"><button class="primary">${L('portals.turnOn')}</button></form>`;
  const recipe = (r: Recipe) => `<li><strong>${esc(r.name)}</strong> <span class="muted">${L(`portals.recipeState.${r.status}`)} · ${Number(r.runs)}/${Number(r.failures)}</span>`
    + (r.status === 'proposed' || r.status === 'broken' ? `<form method="post" action="/settings/portals/recipe/${esc(r.id)}/approve" class="inline"><button class="primary">${L('portals.approve')}</button></form>` : '')
    + (r.status !== 'retired' ? `<form method="post" action="/settings/portals/recipe/${esc(r.id)}/retire" class="inline"><button>${L('portals.retire')}</button></form>` : '') + '</li>';
  const portals = v.portals.map((p) => `<li><strong>${esc(p.name)}</strong> <span class="muted">${esc(new URL(p.url).origin)} · ${esc(p.username)} · ${esc(p.status)}</span>`
    + (p.status === 'approved' ? `<form method="post" action="/settings/portals/${esc(p.id)}/paused" class="inline"><button>${L('portals.pause')}</button></form>` : p.status === 'paused' ? `<form method="post" action="/settings/portals/${esc(p.id)}/approved" class="inline"><button>${L('portals.resume')}</button></form>` : '')
    + (p.status !== 'retired' ? `<form method="post" action="/settings/portals/${esc(p.id)}/retired" class="inline"><button>${L('portals.retire')}</button></form>` : '')
    + (p.status === 'approved' ? `<details class="fold"><summary>${L('portals.allow.title')}</summary><form method="post" action="/settings/portals/${esc(p.id)}/allow"><p class="muted">${L('portals.allow.hint')}</p>${SITE_ALLOWABLE.map((w) => `<p><label><input type="checkbox" name="word" value="${w}"${p.allow.includes(w) ? ' checked' : ''}> ${esc(w)}</label></p>`).join('')}<button>${L('portals.allow.save')}</button></form></details>` : '')
    + (p.recipes.length ? `<ul class="list">${p.recipes.map(recipe).join('')}</ul>` : '') + '</li>').join('');
  const add = `<h2>${L('portals.add')}</h2><form method="post" action="/settings/portals/add" autocomplete="off">`
    + `<p><label>${L('portals.name')} <input name="name" required maxlength="80"></label></p><p><label>${L('portals.url')} <input name="url" type="url" required placeholder="https://"></label></p>`
    + `<p><label>${L('portals.username')} <input name="username" required autocomplete="off"></label></p><p><label>${L('portals.password')} <input name="password" type="password" required autocomplete="new-password"></label></p>`
    + `<p><label>${L('portals.extra')}<br><textarea name="extra" rows="2"></textarea></label></p><p><label><input type="checkbox" name="understood" value="1" required> ${L('portals.understood')}</label></p><button class="primary">${L('portals.add')}</button></form>`;
  const runs = v.runs.map((r) => `<li>${esc(r.portal)}: ${esc(r.goal.slice(0, 80))} <span class="muted">${esc(r.status)} · ${L(`portals.how.${r.how}`)} · ${r.files} · ${esc(r.when)}</span></li>`).join('');
  const comp = `<h2>${L('computer.title')}</h2><p class="muted">${L('computer.note')}</p>` + (v.computerOn
    ? `<p>${L('computer.on')}</p><form method="post" action="/settings/computer/switch"><input type="hidden" name="on" value="0"><button>${L('portals.turnOff')}</button></form>`
    : `<p class="banner error">${L('computer.off')}</p><form method="post" action="/settings/computer/switch"><input type="hidden" name="on" value="1"><button class="primary">${L('portals.turnOn')}</button></form>`);
  return page(c, t(c.lang, 'portals.title'), `<h1>${L('portals.title')}</h1>${banner}<p class="muted">${L('portals.note')}</p>${sw}${comp}`
    + `<ul class="list">${portals || `<li class="muted">${L('portals.none')}</li>`}</ul><p class="muted">${L('portals.recipeNote')}</p>${v.on ? add : ''}`
    + (runs ? `<h2>${L('portals.runs')}</h2><ul class="list">${runs}</ul>` : '') + `<p><a href="/organisation/settings">${L('audit.back')}</a></p>`, 'settings');
}
