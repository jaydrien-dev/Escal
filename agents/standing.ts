import { createHash } from 'node:crypto';
import { DEADLINE_URGENT_DAYS, DEADLINE_WARN_DAYS, FAILED_JOB_FLAG_DAYS, POST_UNCONFIRMED_AFTER_DAYS, PRICE_ENDS_WITHIN_DAYS, QUIET_CLIENT_BUSINESS_DAYS, REORDER_MIN_ORDERS, REORDER_STOP_AFTER_GAPS, UNANSWERED_AFTER_BUSINESS_DAYS } from '../config/asks.ts';
import { businessDaysBetween } from '../chat/followup.ts';
import { LOST, stagesFrom } from '../chat/clients.ts';
import type { Agent } from './capabilities.ts';
import { registerLoop, type Finding, type Loop, type Scope } from './loops.ts';

// What each helper does on its own (founder, 12 Nov 2026). Every one of these only LOOKS at records through the read-only toolbox the loop declared and
// puts an alert in the Inbox for a person (see agents/loops.ts for the control cycle). None of them uses the model, sends anything, approves anything or
// changes a record. The thresholds are placeholders in config/asks.ts.

// Helpers with no standing work say why, so the Settings page is honest about it.
export const NO_STANDING_WORK: Partial<Record<Agent, string>> = {
  research: 'Works only when asked. It has no standing watcher by design (spec D24).',
};

interface Client { id: string; name: string; stage: string | null; type: string }
interface Thread { id: string; client_id: string | null }
interface Msg { id: string; thread_id: string; role: string; author: string | null; content: string; seq: string | number; created_at: Date | string }
const day = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : '');

// Clients still in play: not at the last stage, not Lost.
async function liveClients(s: Scope): Promise<Client[]> {
  const stages = stagesFrom(((await s.read<{ settings: unknown }>('organisations'))[0])?.settings), last = stages[stages.length - 1];
  return (await s.read<Client>('counterparties', { type: 'client' })).filter((c) => (c.stage ?? stages[0]) !== last && c.stage !== LOST);
}
async function lastMessage(s: Scope, threadId: string): Promise<Msg | undefined> {
  return (await s.read<Msg>('chat_messages', { thread_id: threadId })).filter((m) => (m as { label?: string | null }).label !== 'state').sort((x, y) => Number(x.seq) - Number(y.seq)).at(-1);
}
const isClientMail = (m: Msg) => m.role === 'user' && m.author === null && m.content.startsWith('New email from');

const unansweredMail: Loop = {
  id: 'unanswered_mail', agent: 'sales', title: 'Client emails nobody has answered', goal: 'No client is left waiting for an answer.',
  reads: ['counterparties', 'chat_threads', 'chat_messages', 'organisations'], everyMinutes: 60, usesModel: false,
  async look(s) {
    const out: Finding[] = [];
    const clients = new Map((await liveClients(s)).map((c) => [c.id, c]));
    for (const th of await s.read<Thread>('chat_threads')) {
      const c = th.client_id ? clients.get(th.client_id) : undefined, m = c && await lastMessage(s, th.id);
      if (!c || !m || !isClientMail(m)) continue;
      const days = businessDaysBetween(new Date(m.created_at), s.now);
      if (days < UNANSWERED_AFTER_BUSINESS_DAYS) continue;
      const subject = m.content.match(/^Subject: (.*)$/m)?.[1];
      out.push({ key: `unanswered:${m.id}`, source: `counterparty:${c.id}`, link: `/chat/t/${th.id}`, urgent: days >= 5,
        summary: `${c.name} wrote ${days} business days ago and has had no answer`, reason: subject ? `Their last email is "${subject}". Nobody has replied in their chat.` : 'Their last email has no reply in their chat.' });
    }
    return out;
  },
};

const quietClients: Loop = {
  id: 'quiet_clients', agent: 'sales', title: 'Clients gone quiet', goal: 'No live client goes unnoticed for a week.',
  reads: ['counterparties', 'chat_threads', 'chat_messages', 'organisations'], everyMinutes: 360, usesModel: false, repeatAfterDays: 7,
  async look(s) {
    const out: Finding[] = [], activity = await s.lastActivity();
    const clients = new Map((await liveClients(s)).map((c) => [c.id, c]));
    for (const th of await s.read<Thread>('chat_threads')) {
      const c = th.client_id ? clients.get(th.client_id) : undefined, at = activity.get(th.id);
      // A client at Quoted has the quote chaser, and an unanswered email has its own check, so neither is repeated here.
      if (!c || !at || c.stage === 'Quoted') continue;
      const m = await lastMessage(s, th.id);
      if (m && isClientMail(m)) continue;
      const days = businessDaysBetween(at, s.now);
      if (days >= QUIET_CLIENT_BUSINESS_DAYS) out.push({ key: `quiet:${c.id}:${c.stage ?? ''}`, source: `counterparty:${c.id}`, link: `/chat/t/${th.id}`, summary: `${c.name} has been at ${c.stage ?? 'the first stage'} for ${days} business days with no message`, reason: 'Nothing has been said in their chat since then. Move them on, or write to them.' });
    }
    return out;
  },
};

const priceEnds: Loop = {
  id: 'price_ends', agent: 'admin', title: 'Prices about to end', goal: 'A quote never finds the price book empty by surprise.',
  reads: ['prices', 'counterparties'], everyMinutes: 360, usesModel: false,
  async look(s) {
    const prices = await s.read<{ id: string; counterparty_id: string; item: string; value: string; currency: string; valid_from: Date | string | null; valid_to: Date | string | null }>('prices');
    const names = new Map((await s.read<{ id: string; name: string }>('counterparties')).map((c) => [c.id, c.name]));
    const today = s.now.toISOString().slice(0, 10), until = new Date(s.now.getTime() + PRICE_ENDS_WITHIN_DAYS * 86_400_000).toISOString().slice(0, 10);
    const out: Finding[] = [];
    for (const p of prices) {
      const to = day(p.valid_to);
      if (!to || to < today || to > until) continue;
      // A later price for the same supplier and item (no end, or ending after this one) means it is covered.
      if (prices.some((q) => q.id !== p.id && q.counterparty_id === p.counterparty_id && q.item.toLowerCase() === p.item.toLowerCase() && (!q.valid_to || day(q.valid_to) > to))) continue;
      out.push({ key: `price_ends:${p.id}`, source: `price:${p.id}`, summary: `${names.get(p.counterparty_id) ?? 'A supplier'}'s price for ${p.item} (${p.value} ${p.currency}) ends on ${to}`, reason: 'No newer price for the same item and supplier is on record, so quotes after that date will find none. Ask for a fresh price list: a note you can send is below (it is not sent for you).',
        draft: `Hello ${names.get(p.counterparty_id) ?? 'there'},\n\nYour price for ${p.item} (${p.value} ${p.currency}) is valid until ${to}. Could you please send your updated price list, with the date it starts and how long it is valid?\n\nThank you.`, urgent: to <= day(new Date(s.now.getTime() + 2 * 86_400_000)) });
    }
    return out;
  },
};

const mailboxHealth: Loop = {
  id: 'mailbox_health', agent: 'admin', title: 'A mailbox that cannot be read', goal: 'New mail never stops arriving without anyone noticing.',
  reads: ['mailboxes'], everyMinutes: 30, usesModel: false,
  async look(s) {
    return (await s.read<{ connection_id: string; username: string; last_error: string | null }>('mailboxes')).filter((m) => m.last_error).map((m): Finding => ({
      key: `mailbox:${m.connection_id}:${m.last_error!.slice(0, 60)}`, source: `mailbox:${m.connection_id}`, link: '/organisation/settings', urgent: true,
      summary: `The mailbox ${m.username} could not be read`, reason: `${m.last_error!.slice(0, 200)} New mail from it is not arriving until this is fixed.`,
    }));
  },
};

const overdueActions: Loop = {
  id: 'overdue_actions', agent: 'secretary', title: 'Meeting action items past their date', goal: 'Nothing promised in a meeting is forgotten.',
  reads: ['meeting_actions'], everyMinutes: 360, usesModel: false,
  async look(s) {
    const today = s.now.toISOString().slice(0, 10);
    return (await s.read<{ id: string; task: string; due_on: Date | string | null; status: string; source_lines: string }>('meeting_actions', { status: 'open' }))
      .filter((x) => x.due_on && day(x.due_on) < today)
      .map((x): Finding => ({ key: `overdue:${x.id}`, source: `meeting_action:${x.id}`, summary: `Overdue: ${x.task}`, reason: `It was due on ${day(x.due_on)}, from a meeting (${x.source_lines}).`, urgent: businessDaysBetween(new Date(x.due_on as string), s.now) > 5 }));
  },
};

const failedJobs: Loop = {
  id: 'failed_jobs', agent: 'admin', title: 'Helper jobs that did not finish', goal: 'A job that quietly failed is never mistaken for one that worked.',
  reads: ['agent_tasks'], everyMinutes: 60, usesModel: false,
  async look(s) {
    const since = s.now.getTime() - FAILED_JOB_FLAG_DAYS * 86_400_000;
    return (await s.read<{ id: string; goal: string; agent: string; status: string; parent_id: string | null; created_at: Date | string }>('agent_tasks'))
      .filter((t) => !t.parent_id && (t.status === 'failed' || t.status === 'stopped') && new Date(t.created_at).getTime() >= since)
      .map((t): Finding => ({ key: `job:${t.id}`, source: `agent_task:${t.id}`, summary: `A helper's job did not finish: ${t.goal.slice(0, 80)}`, reason: `It ended as "${t.status}". Nothing was changed. Ask again, in smaller parts if it was large.` }));
  },
};

// A suggestion, not an action: clients at the first stage with no quote, while prices are on record. The link opens the chat with the request typed in,
// ready for the person to send; the previews it makes still each need their own "Do it".
const suggestQuotes: Loop = {
  id: 'suggest_quotes', agent: 'sales', title: 'Clients waiting for a first quote', goal: 'Nobody waits for a quote just because nobody asked.',
  reads: ['counterparties', 'quotes', 'prices', 'organisations'], everyMinutes: 360, usesModel: false, repeatAfterDays: 3,
  async look(s) {
    const stages = stagesFrom(((await s.read<{ settings: unknown }>('organisations'))[0])?.settings);
    const today = s.now.toISOString().slice(0, 10);
    const priced = (await s.read<{ valid_from: Date | string | null; valid_to: Date | string | null }>('prices')).some((p) => (!p.valid_from || day(p.valid_from) <= today) && (!p.valid_to || day(p.valid_to) >= today));
    if (!priced) return [];
    const quoted = new Set((await s.read<{ client_id: string; status: string }>('quotes')).filter((q) => q.status !== 'rejected').map((q) => q.client_id));
    const waiting = (await s.read<Client>('counterparties', { type: 'client' })).filter((c) => (c.stage ?? stages[0]) === stages[0] && !quoted.has(c.id));
    if (!waiting.length) return [];
    const ids = waiting.map((c) => c.id).sort();
    return [{ key: `suggest_quotes:${createHash('sha256').update(ids.join(',')).digest('hex').slice(0, 16)}`, source: `counterparty:${ids[0]}`, lane: 'decide',
      link: '/chat?say=quote%20everyone%20who%20has%20not%20been%20quoted',
      summary: `${waiting.length} client${waiting.length === 1 ? ' is' : 's are'} waiting for a first quote: should I quote ${waiting.length === 1 ? 'them' : 'them all'}?`,
      reason: 'They have no quote yet and there are prices on record. You get a preview for each one before anything happens.' }];
  },
};

// A client who usually reorders (founder, 13 Nov 2026): from the days their quotes were approved, only a pattern in their OWN history (at least REORDER_MIN_ORDERS), never a price
// or a guess. "Usually" is the middle of the gaps between their orders. It is flagged once they are as late as that usual gap, and stops when they are far past it. The link opens
// their chat with "same as last time" typed in; the preview that makes still needs "Do it". Nothing is made or sent here. A client already being quoted again is left alone.
const reorders: Loop = {
  id: 'reorders', agent: 'sales', title: 'Clients who usually reorder', goal: 'A regular client is not forgotten when their next order is due.',
  reads: ['counterparties', 'quotes', 'approvals', 'chat_threads'], everyMinutes: 720, usesModel: false, repeatAfterDays: 14,
  async look(s) {
    const quotes = await s.read<{ id: string; client_id: string; status: string }>('quotes');
    const owner = new Map(quotes.filter((q) => q.status === 'approved').map((q) => [`quote:${q.id}`, q.client_id]));
    const being = new Set(quotes.filter((q) => q.status === 'draft' || q.status === 'pending_approval').map((q) => q.client_id));
    const when = new Map<string, number[]>();
    for (const ap of await s.read<{ decided_at: Date | string | null; proposal: { source?: { ref?: string } } | null }>('approvals', { status: 'approved' })) {
      const c = owner.get(ap.proposal?.source?.ref ?? '');
      if (c && ap.decided_at) when.set(c, [...(when.get(c) ?? []), new Date(ap.decided_at).getTime()]);
    }
    const names = new Map((await s.read<Client>('counterparties', { type: 'client' })).filter((c) => c.stage !== LOST).map((c) => [c.id, c.name]));
    const threads = await s.read<Thread>('chat_threads');
    const out: Finding[] = [], DAY = 86_400_000;
    for (const [id, all] of when) {
      const times = [...new Set(all.map((t) => Math.floor(t / DAY)))].sort((x, y) => x - y); // two approvals on one day are one order
      const name = names.get(id), th = threads.find((x) => x.client_id === id);
      if (!name || !th || being.has(id) || times.length < REORDER_MIN_ORDERS) continue;
      const gaps = times.slice(1).map((t, i) => t - times[i]).sort((x, y) => x - y);
      const usual = gaps.length % 2 ? gaps[(gaps.length - 1) / 2] : (gaps[gaps.length / 2 - 1] + gaps[gaps.length / 2]) / 2;
      const since = Math.floor(s.now.getTime() / DAY) - times[times.length - 1];
      if (usual < 1 || since < usual || since > usual * REORDER_STOP_AFTER_GAPS) continue;
      out.push({ key: `reorder:${id}:${times[times.length - 1]}`, source: `counterparty:${id}`, lane: 'decide', link: `/chat/t/${th.id}?say=${encodeURIComponent('same as last time')}`,
        summary: `${name} usually reorders about every ${Math.round(usual)} days; the last was ${since} days ago`, reason: `Worked out from the ${times.length} days their quotes were approved. A preview of the same order as last time is one tap away, and nothing happens until you press "Do it".` });
    }
    return out;
  },
};


// An approved post that goes out by a person's hand gets no word back by itself, so it is asked about once: was it put up, and how did it go? Reads only what the helpers prepared and the cards.
const unconfirmedPosts: Loop = {
  id: 'unconfirmed_posts', agent: 'marketing', title: 'Approved posts nobody has reported on', goal: 'A post that was approved is either out, or someone knows why not.',
  reads: ['agent_outputs', 'approvals'], everyMinutes: 360, usesModel: false,
  async look(s) {
    const outs = await s.read<{ id: string; kind: string; approval_id: string | null; content: Record<string, unknown> }>('agent_outputs');
    const done = new Set(outs.filter((o) => o.kind === 'post_result').map((o) => String(o.content.post_id)));
    const events = new Map(outs.filter((o) => o.kind === 'post_event').map((o) => [String(o.content.post_id), o.content]));
    const out: Finding[] = [];
    for (const p of outs.filter((o) => o.kind === 'post_draft' && o.approval_id)) {
      const [ap] = await s.read<{ status: string; decided_at: Date | string | null }>('approvals', { id: p.approval_id });
      if (ap?.status !== 'approved' || !ap.decided_at || done.has(p.id) || events.get(p.id)?.status === 'published') continue;
      const days = Math.floor((s.now.getTime() - new Date(ap.decided_at).getTime()) / 86_400_000);
      if (days < POST_UNCONFIRMED_AFTER_DAYS) continue;
      out.push({ key: `post_unconfirmed:${p.id}`, source: `agent_output:${p.id}`, link: '/inbox', summary: `A ${String(p.content.channel).replace(/_/g, ' ')} approved ${days} days ago has no word on whether it went up`,
        reason: String(events.get(p.id)?.reason ?? 'It was approved, and no one has said how it went.') });
    }
    return out;
  },
};
// Deadlines (founder, 17 Nov 2026: "ESPECIALLY DEADLINES"): raised before they are due and again, as a new alert, when one is missed. Reads only the deadline list.
const deadlinesDue: Loop = {
  id: 'deadlines_due', agent: 'accounting', title: 'Deadlines coming up or missed', goal: 'No deadline passes without someone having been told.',
  reads: ['deadlines'], everyMinutes: 120, usesModel: false,
  async look(s) {
    const today = s.now.toISOString().slice(0, 10), until = new Date(s.now.getTime() + DEADLINE_WARN_DAYS * 86_400_000).toISOString().slice(0, 10);
    const out: Finding[] = [];
    for (const d of await s.read<{ id: string; title: string; due_on: Date | string; owed_to: string | null; kind: string }>('deadlines', { status: 'open' })) {
      const due = day(d.due_on);
      if (due > until) continue;
      const n = Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000), late = n < 0;
      out.push({ key: `deadline:${d.id}:${late ? 'late' : 'soon'}`, source: `deadline:${d.id}`, link: '/settings/money', urgent: late || n <= DEADLINE_URGENT_DAYS,
        summary: late ? `MISSED: "${d.title}" was due on ${due} (${-n} day${n === -1 ? '' : 's'} ago)` : `"${d.title}" is due ${n === 0 ? 'today' : `in ${n} day${n === 1 ? '' : 's'}, on ${due}`}`,
        reason: `${d.kind}${d.owed_to ? `, to ${d.owed_to}` : ''}. Say when it is done and it leaves the list; nothing is paid or filed for you.` });
    }
    return out;
  },
};

// Session 28: a calendar that cannot be read is said so, because "nothing on today" would otherwise look like a free day. Reads only the connection status.
const calendarHealth: Loop = {
  id: 'calendar_health', agent: 'secretary', title: 'Calendar that could not be read', goal: 'A calendar that stopped syncing is noticed, not mistaken for an empty day.',
  reads: ['workplace_accounts'], everyMinutes: 60, usesModel: false,
  async look(s) {
    return (await s.read<{ connection_id: string; username: string; calendars: unknown[]; last_error: string | null }>('workplace_accounts')).filter((w) => w.last_error && w.calendars.length).map((w): Finding => ({
      key: `calendar:${w.connection_id}:${w.last_error!.slice(0, 60)}`, source: `connection:${w.connection_id}`, link: '/organisation/settings', urgent: false,
      summary: `The calendar of ${w.username} could not be read`, reason: `${w.last_error!.slice(0, 200)} Until this is fixed, what is on the calendar may be out of date, and free time cannot be trusted.` }));
  },
};

export const STANDING: Loop[] = [unansweredMail, quietClients, priceEnds, mailboxHealth, overdueActions, failedJobs, suggestQuotes, reorders, unconfirmedPosts, deadlinesDue, calendarHealth];

let registered = false;
export function registerStandingLoops(): void {
  if (registered) return;
  registered = true;
  for (const l of STANDING) registerLoop(l);
}
