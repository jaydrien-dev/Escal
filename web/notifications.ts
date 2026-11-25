import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { alertActions } from './alertactions.ts';
import { icon } from './icons.ts';
import { t } from './i18n.ts';
import { snoozeChips } from './inboxextras.ts';
import { esc, type Ctx } from './pages.ts';

// The bell in the top bar (founder, 17 Nov 2026): everything that needs a person, from every place, as ONE list, with the same things the old Inbox page let a person do
// (approve, reject, done, remind me later, not useful, ask the helper) plus read and unread. A small popup on press; "View all" stretches the same list down the right edge.
// Acting posts to the same routes as before and comes back to the page the person was on (?back=). No script: details elements and a tick box.
export type NoteKind = 'alert' | 'approval' | 'chat' | 'memory' | 'work' | 'task' | 'offer' | 'join';
/** A colour group for each line, so one list is still easy to scan: decide (blue), urgent (red), question (grey), to do (green), for your information (light). The word is always shown too. */
export type NoteCat = 'decide' | 'urgent' | 'question' | 'todo' | 'info';
export const catOf = (n: Pick<Note, 'kind' | 'urgent' | 'quickMemory'>): NoteCat => n.urgent ? 'urgent' : n.kind === 'approval' || n.kind === 'join' || n.kind === 'offer' || (n.kind === 'memory' && n.quickMemory) ? 'decide' : n.kind === 'task' ? 'todo' : n.kind === 'memory' ? 'info' : 'question';
export interface Note {
  key: string; kind: NoteKind; id: string; text: string; from: string; href: string; urgent?: boolean; read?: boolean; at?: number /* when it last asked for attention (ms); a repeat raises it */;
  briefing?: boolean; alertKey?: string; link?: string | null; quickMemory?: boolean; suggestReject?: boolean;
}

export const NOTE_KEY = /^(alert|approval|chat|memory|work|task|join|room|stuck):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^offer$/;

// --- read and unread: per person, kept as audit lines (append-only, nothing new to migrate). The latest line for a key wins.
// ponytail: reads every read/unread line of this person on each page; keep a small table if a person has thousands.
export async function readKeys(a: Actor): Promise<Map<string, number>> {
  const rows = [...await a.dal.find<{ actor: string; entity: string; at: Date | string; action: string }>('audit_log', { action: 'notice.read' }), ...await a.dal.find<{ actor: string; entity: string; at: Date | string; action: string }>('audit_log', { action: 'notice.unread' })]
    .filter((r) => r.actor === a.profileId).sort((x, y) => +new Date(x.at) - +new Date(y.at));
  const read = new Map<string, number>(); // key -> when it was last marked read; a line is read only if nothing has asked for attention since
  for (const r of rows) { const k = r.entity.replace(/^notice:/, ''); if (r.action === 'notice.read') read.set(k, +new Date(r.at)); else read.delete(k); }
  return read;
}
/** Lines this person deleted from their list (nothing is erased: a line the helpers raise again later comes back). key -> when it was deleted. */
export async function hiddenKeys(a: Actor): Promise<Map<string, number>> {
  const gone = new Map<string, number>();
  for (const r of await a.dal.find<{ actor: string; entity: string; at: Date | string }>('audit_log', { action: 'notice.hidden' })) if (r.actor === a.profileId) gone.set(r.entity.replace(/^notice:/, ''), Math.max(gone.get(r.entity.replace(/^notice:/, '')) ?? 0, +new Date(r.at)));
  return gone;
}
export async function markNotices(a: Actor, keys: string[], state: 'read' | 'unread' | 'hidden'): Promise<void> {
  for (const k of new Set(keys.filter((x) => NOTE_KEY.test(x)))) await appendAudit(a.dal, { actor: a.profileId, action: `notice.${state}`, entity: `notice:${k}` });
}

const POPUP = 6; // lines shown in the small popup
const SAFE = /^\/(?!\/)[\w\-./?=&%#]*$/;
export const safeBack = (v: string | null | undefined): string | undefined => v && SAFE.test(v) && !v.startsWith('/login') ? v : undefined;

export function notifications(c: Ctx, notes: Note[]): string {
  const back = encodeURIComponent(c.path);
  const withBack = (html: string) => html.replace(/action="(\/(?:inbox|approvals)\/[^"?]+)"/g, (_m, p) => `action="${p}?back=${back}"`);
  const post = (path: string, label: string, cls = '') => `<form method="post" action="${path}?back=${back}" class="inline"><button${cls ? ` class="${cls}"` : ''}>${esc(label)}</button></form>`;
  const acts = (n: Note) => {
    const T = (k: string) => t(c.lang, k);
    if (n.kind === 'alert') return post(`/inbox/alert/${n.id}/done`, T('inbox.alert.done'), 'primary') + post(`/inbox/alert/${n.id}/snooze`, T('inbox.alert.snooze')) + post(`/inbox/alert/${n.id}/dismiss`, T('inbox.alert.dismiss')) + withBack(alertActions(c, { id: n.id, key: n.alertKey ?? '', link: n.link ?? null }));
    if (n.kind === 'approval') return post(`/approvals/${n.id}/approve`, T('card.approve'), n.suggestReject ? '' : 'primary') + post(`/approvals/${n.id}/reject`, T('card.reject'), n.suggestReject ? 'primary' : 'danger') + withBack(snoozeChips(c, 'approval', n.id));
    if (n.kind === 'join') return post(`/organisation/requests/${n.id}/approve`, T('org.accept'), 'primary') + post(`/organisation/requests/${n.id}/decline`, T('org.decline'), '');
    if (n.kind === 'memory' && n.quickMemory) return post(`/inbox/memory/${n.id}/approve`, T('card.approve'), 'primary') + post(`/inbox/memory/${n.id}/reject`, T('card.reject'), 'danger');
    return '';
  };
  const row = (n: Note) => {
    const flag = (state: 'read' | 'unread' | 'hidden', label: string, go = '', cls = '') => `<form method="post" action="/notifications/read?back=${back}" class="inline"><input type="hidden" name="key" value="${esc(n.key)}"><input type="hidden" name="state" value="${state}">${go ? `<input type="hidden" name="go" value="${esc(go)}">` : ''}<button${cls ? ` class="${cls}"` : ''}>${esc(label)}</button></form>`;
    const cat = catOf(n);
    return `<li class="nrow cat-${cat}${n.read ? '' : ' unread'}"><details><summary${n.urgent ? ' class="urgent"' : ''}><span class="nfrom"><span class="ncat">${esc(t(c.lang, `notif.cat.${cat}`))}</span> ${n.read ? '' : `<span class="udot" role="img" aria-label="${esc(t(c.lang, 'notif.unread'))}"></span>`}${esc(n.from)}</span><span class="ntext">${esc(n.text.slice(0, 160))}</span></summary>`
      + `<div class="nact actions">${flag('read', t(c.lang, 'notif.open'), n.href, '')}${acts(n)}${n.read ? flag('unread', t(c.lang, 'notif.markUnread')) : flag('read', t(c.lang, 'notif.markRead'))}${flag('hidden', t(c.lang, 'notif.delete'), '', 'danger')}</div></details></li>`;
  };
  notes = [...notes].sort((x, y) => (y.at ?? 0) - (x.at ?? 0)); // newest first: a repeat brings the original to the top
  const unread = notes.filter((n) => !n.read);
  const allRead = unread.length ? `<form method="post" action="/notifications/read?back=${back}" class="inline">${unread.map((n) => `<input type="hidden" name="key" value="${esc(n.key)}">`).join('')}<input type="hidden" name="state" value="read"><button class="nmark">${esc(t(c.lang, 'notif.markAll'))}</button></form>` : '';
  const clear = notes.length ? `<form method="post" action="/notifications/read?back=${back}" class="inline">${notes.map((n) => `<input type="hidden" name="key" value="${esc(n.key)}">`).join('')}<input type="hidden" name="state" value="hidden"><button class="nmark">${esc(t(c.lang, 'notif.deleteAll'))}</button></form>` : '';
  const list = (xs: Note[]) => xs.length ? `<ul class="nlist">${xs.map(row).join('')}</ul>` : `<p class="muted nempty">${esc(t(c.lang, 'notif.empty'))}</p>`;
  const label = t(c.lang, 'notif.title');
  // unread first, then the newest order the page already gave
  const ordered = [...unread, ...notes.filter((n) => n.read)];
  return `<details class="tool notif"><summary aria-label="${esc(label)}" title="${esc(label)}">${icon('bell')}${unread.length ? `<span class="count" aria-label="${esc(t(c.lang, 'inbox.waiting', { n: unread.length }))}">${unread.length}</span>` : ''}</summary>`
    + `<input type="checkbox" id="nv" class="nview" aria-hidden="true" tabindex="-1">`
    + `<div class="npop" role="region" aria-label="${esc(label)}"><div class="nhead"><h2>${esc(label)}</h2>${allRead}${clear}</div>${list(ordered.slice(0, POPUP))}`
    + (notes.length ? `<label for="nv" class="btn nall">${esc(t(c.lang, 'notif.viewAll'))}</label>` : '') + `</div>`
    + `<aside class="ndrawer" aria-label="${esc(label)}"><div class="nhead"><h2>${esc(label)}</h2>${allRead}${clear}<label for="nv" class="btn">${esc(t(c.lang, 'notif.close'))}</label></div>${list(ordered)}</aside></details>`;
}
