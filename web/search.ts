import type { Actor } from '../accounts/accounts.ts';
import { filingView, KINDS } from '../agents/filing.ts';
import { t } from './i18n.ts';
import { esc, page, type Ctx } from './pages.ts';

// One search box (founder, 15 Nov 2026). It looks only at what this person may already see: the filing index (every quote, message, order, document, memory item, price, job, with the same
// rules as the Filing page: documents and prices for admins, memory by its privacy rules), the clients, the chats, and the helpers' jobs. Nothing here decides or changes anything.
export interface Found { clients: { id: string; name: string; thread: string | null }[]; chats: { id: string; title: string }[]; jobs: { id: string; agent: string; goal: string }[]; filed: { code: string; title: string; kind: string }[] }
const has = (s: string | null | undefined, q: string) => !!s && s.toLowerCase().includes(q);

export async function searchAll(a: Actor, raw: string): Promise<Found & { q: string }> {
  const q = raw.trim().toLowerCase().slice(0, 100);
  if (q.length < 2) return { q: raw.trim().slice(0, 100), clients: [], chats: [], jobs: [], filed: [] };
  const threads = await a.dal.find<{ id: string; title: string | null; client_id: string | null }>('chat_threads');
  const clients = (await a.dal.find<{ id: string; name: string; email: string | null }>('counterparties', { type: 'client' })).filter((c) => has(c.name, q) || has(c.email, q)).slice(0, 8)
    .map((c) => ({ id: c.id, name: c.name, thread: threads.find((x) => x.client_id === c.id)?.id ?? null }));
  const chats = threads.filter((x) => !x.client_id && has(x.title, q)).slice(0, 8).map((x) => ({ id: x.id, title: x.title ?? '' }));
  const jobs = (await a.dal.find<{ id: string; agent: string; goal: string; parent_id: string | null }>('agent_tasks')).filter((x) => !x.parent_id && has(x.goal, q)).slice(0, 8).map((x) => ({ id: x.id, agent: x.agent, goal: x.goal.slice(0, 140) }));
  const filed = (await filingView(a, q)).entries.slice(0, 12).map((e) => ({ code: e.code, title: e.title, kind: e.kind }));
  return { q: raw.trim().slice(0, 100), clients, chats, jobs, filed };
}

export function searchPage(c: Ctx, f: Found & { q: string }): string {
  const n = f.clients.length + f.chats.length + f.jobs.length + f.filed.length;
  const group = (key: string, rows: string[]) => rows.length ? `<h2>${esc(t(c.lang, key))}</h2><ul class="list">${rows.map((r) => `<li>${r}</li>`).join('')}</ul>` : '';
  const body = `<h1>${esc(t(c.lang, 'tools.search'))}</h1><form method="get" action="/search" class="inline" role="search"><label class="sr" for="sq">${esc(t(c.lang, 'tools.search'))}</label><input id="sq" type="search" name="q" value="${esc(f.q)}" maxlength="100" placeholder="${esc(t(c.lang, 'tools.searchHint'))}" required> <button class="primary">${esc(t(c.lang, 'tools.go'))}</button></form>`
    + (f.q.trim().length < 2 ? `<p class="muted">${esc(t(c.lang, 'search.short'))}</p>`
      : n === 0 ? `<p class="muted">${esc(t(c.lang, 'search.none', { q: f.q }))}</p>`
      : group('search.clients', f.clients.map((x) => x.thread ? `<a href="/chat/t/${esc(x.thread)}">${esc(x.name)}</a>` : esc(x.name)))
        + group('search.chats', f.chats.map((x) => `<a href="/chat/t/${esc(x.id)}">${esc(x.title)}</a>`))
        + group('search.jobs', f.jobs.map((x) => `<strong>${esc(t(c.lang, `helper.name.${x.agent === 'strategy' ? 'admin' : x.agent}`))}</strong> ${esc(x.goal)}`))
        + group('search.filed', f.filed.map((x) => `<a href="/memory?view=browse&q=${encodeURIComponent(x.code)}"><strong class="code">${esc(x.code)}</strong></a> ${esc(x.title)} <span class="muted">${esc(KINDS[x.kind]?.one ?? x.kind)}</span>`)));
  return page(c, t(c.lang, 'tools.search'), body, 'search');
}
