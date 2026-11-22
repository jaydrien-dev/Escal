import type { Actor } from '../accounts/accounts.ts';
import { capLabel } from '../config/usage.ts';
import { listWorkplace } from '../integrations/files.ts';
import { listMailboxes } from '../integrations/mailbox.ts';
import { usageToday } from '../config/usage.ts';
import { t } from './i18n.ts';
import { esc, type Ctx } from './pages.ts';

// The day-one brief: what the platform has read and understood so far, in numbers an admin can check, and what is waiting for a tap. It appears only
// once something is connected, and says "nothing yet" rather than a figure it does not have. Admins only (spend and connections are theirs).
export interface Brief {
  mail: { read: number; boxes: number; lastAt: Date | string | null; error: string | null };
  files: { read: number; folders: number };
  events: number;
  clientsFromMail: number;
  memory: { current: number; waiting: number };
  spend: { calls: number; limit: number };
}

export async function briefView(a: Actor): Promise<Brief | null> {
  if (a.role !== 'admin') return null;
  const [boxes, accounts] = await Promise.all([listMailboxes(a.dal), listWorkplace(a.dal)]);
  const live = boxes.filter((b) => b.status === 'connected'), liveFiles = accounts.filter((w) => w.status === 'connected');
  if (!live.length && !liveFiles.length) return null;
  const items = await a.dal.find<{ status: string }>('memory_items');
  const u = await usageToday(a.dal);
  const last = live.flatMap((b) => (b.last_pull_at ? [new Date(b.last_pull_at)] : [])).sort((x, y) => +y - +x)[0] ?? null;
  return {
    mail: { read: (await a.dal.find('mail_messages')).length, boxes: live.length, lastAt: last, error: live.find((b) => b.last_error)?.last_error ?? null },
    files: { read: new Set((await a.dal.find<{ file_id: string }>('workplace_files')).map((f) => f.file_id)).size, folders: liveFiles.reduce((n, w) => n + w.files.length, 0) },
    events: (await a.dal.find('workplace_events')).length,
    clientsFromMail: (await a.dal.find('audit_log', { action: 'client.opened_from_email' })).length,
    memory: { current: items.filter((i) => i.status === 'current').length, waiting: items.filter((i) => i.status === 'proposed').length },
    spend: { calls: u.calls, limit: u.limit },
  };
}

export function briefHtml(c: Ctx, b: Brief): string {
  const line = (key: string, n: number | string) => `<li>${esc(t(c.lang, key, { n: String(n) }))}</li>`;
  const mail = b.mail.boxes ? line('brief.mail', b.mail.read) : '';
  const reading = b.mail.boxes && !b.mail.lastAt ? `<p class="muted" role="status">${esc(t(c.lang, 'brief.reading'))}</p>` : '';
  return `<details class="fold"${b.memory.waiting ? ' open' : ''}><summary>${esc(t(c.lang, 'brief.title'))}</summary>${reading}<ul class="list">${mail}`
    + (b.files.folders ? line('brief.files', b.files.read) : '') + (b.events ? line('brief.events', b.events) : '')
    + line('brief.clients', b.clientsFromMail) + line('brief.memory', b.memory.current)
    + (b.memory.waiting ? `<li><strong>${esc(t(c.lang, 'brief.waiting', { n: String(b.memory.waiting) }))}</strong></li>` : '')
    + `<li>${esc(t(c.lang, 'brief.spend', { calls: String(b.spend.calls), limit: capLabel(b.spend.limit) }))}</li></ul>`
    + (b.mail.error ? `<p role="alert">${esc(t(c.lang, 'mail.error'))}: ${esc(b.mail.error)}</p>` : '')
    + `<p class="muted">${esc(t(c.lang, 'brief.note'))}</p></details>`;
}
