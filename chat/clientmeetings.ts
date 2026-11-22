import type { Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { raiseAlert } from '../agents/loops.ts';
import { events, localDay, localTime, type Event } from '../agents/secretary.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Meetings with a client (Session 28), read from the connected calendar: an event whose title names exactly one client of the business (two with the same name are not guessed between).
//  - Coming up in the next day: one alert to that client's chat, carrying an agenda written from the records (fixed wording, no model, no cost or margin). Shown, never sent.
//  - Ended in the last day: a short thank-you is prepared in that client's chat for one tap ("Do it" approves it), once per event.
// Only the title is read. Nothing is sent, booked or changed.
const DAY = 86_400_000, EVERY_MS = 30 * 60_000, MAX_PER_PASS = 5;
const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'admin', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const norm = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const num = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-GB', { maximumFractionDigits: 2 });

async function agenda(dal: TenantDal, e: Event, c: { id: string; name: string; stage?: string | null }): Promise<string> {
  const quotes = (await dal.find<{ status: string; items: { sell: number; quantity: number; currency: string }[] }>('quotes', { client_id: c.id })).filter((q) => q.items.length && q.status !== 'rejected');
  const pays = (await dal.find<{ counterparty_id: string; status: string }>('client_payments', { counterparty_id: c.id })).filter((p) => p.status !== 'not_received');
  return [`Agenda: ${e.title}`, `1. Where things stand with ${c.name}${c.stage ? ` (now at ${c.stage})` : ''}.`,
    `2. Quotes: ${quotes.length ? quotes.map((q) => `${q.status.replace('_', ' ')}, ${num(q.items.reduce((s, l) => s + l.sell * l.quantity, 0))} ${q.items[0].currency}`).join('; ') : 'none on record'}.`,
    `3. Payment: ${pays.length ? 'marked received' : 'none marked received yet'}.`, '4. Anything they want to change or add.', '5. Next steps and dates.'].join('\n');
}

export async function sweepMeetings(dal: TenantDal, now = new Date()): Promise<number> {
  if (await allPaused(dal)) return 0;
  const a = system(dal), all = (await events(a, new Date(now.getTime() - DAY), new Date(now.getTime() + DAY))).filter((e) => !e.allDay);
  if (!all.length) return 0;
  const clients = (await dal.find<{ id: string; name: string; stage: string | null }>('counterparties', { type: 'client' })).filter((c) => c.name.trim().length > 2);
  const done = new Set((await dal.find<{ action: string; entity: string }>('audit_log')).filter((x) => x.action === 'meeting.followup_offered').map((x) => x.entity));
  let n = 0;
  for (const e of all) {
    if (n >= MAX_PER_PASS) break;
    const hit = clients.filter((c) => norm(e.title).includes(norm(c.name)));
    if (hit.length !== 1) continue;
    const th = (await dal.find<{ id: string }>('chat_threads', { client_id: hit[0].id }))[0];
    if (e.end <= now) { // it has ended: the thank-you
      if (!th || done.has(e.ref) || e.end.getTime() < now.getTime() - DAY) continue;
      await (await import('./session.ts')).prepareMeetingFollowup(a, th.id, { itemId: e.ref.replace('memory_item:', ''), title: e.title });
      n++;
    } else if (e.start.getTime() <= now.getTime() + DAY) { // it is coming: the agenda
      const raised = await raiseAlert(dal, { id: 'meetings', agent: 'secretary' }, { key: `meeting:${e.id}`, source: `counterparty:${hit[0].id}`, lane: 'work', link: th ? `/chat/t/${th.id}` : '/chat', draft: await agenda(dal, e, hit[0]),
        summary: `"${e.title}" is on the calendar for ${localDay(e.start)} ${localTime(e.start)}`,
        reason: `The title names ${hit[0].name}. Read from the connected calendar (${e.ref}). A suggested agenda from your records is attached; after the meeting a short thank-you will be ready in their chat. Nothing was sent or booked.` });
      if (raised) n++;
    }
  }
  return n;
}

const lastRun = new Map<string, number>();
export async function sweepMeetingsOften(dal: TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < EVERY_MS) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return sweepMeetings(dal, now);
}
