import type { Actor } from '../accounts/accounts.ts';
import { AccountError } from '../accounts/accounts.ts';
import { accountingOn, addDeadline, addMoney, closeDeadline, DEADLINE_KINDS, fromMinor, listDeadlines, moneyView, MONEY_KINDS, OFF, ymd } from '../accounting/accounting.ts';
import { syncStripe } from '../accounting/stripe.ts';
import type { ChatTool, ToolCtx } from './chattools.ts';
import type { ToolSpec } from './llm.ts';
import { sourcesFor } from './plan-tools.ts';
import type { Ctx, Tool } from './team.ts';

// The accounting helper's tools (founder, 17 Nov 2026), all behind the `accounting` switch. Every date and figure rests on the person's exact words (checked against the chat by the platform) or on a record the helper
// read; a tax or legal date is never filled in from memory. Nothing here pays, files or moves money: "done" is the person's word, recorded as such.
const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const SRC = { quotes: { type: 'array', items: { type: 'string' }, description: 'exact words the person wrote in this chat' }, basis: { type: 'array', items: { type: 'string' }, description: 'refs of records you read' } };

const DEADLINE: ToolSpec = {
  name: 'save_deadline',
  description: `Put a deadline on the list: something due on a date (a tax filing, a licence renewal, a bill, a utility, a subscription, a payment). kind: ${DEADLINE_KINDS.join(', ')}. due_on is YYYY-MM-DD. It must rest on the person's own words (quotes) or a record or page you really read (basis); never fill a tax or legal date or rule from memory. An amount needs its currency.`,
  parameters: { type: 'object', properties: { title: { type: 'string' }, kind: { type: 'string', enum: [...DEADLINE_KINDS] }, due_on: { type: 'string' }, owed_to: { type: 'string' }, amount: { type: 'number' }, currency: { type: 'string' }, ...SRC }, required: ['title', 'kind', 'due_on'] },
};
const LIST_D: ToolSpec = { name: 'list_deadlines', description: 'The deadlines still open (or done or dismissed), soonest first, with how many days away and what each rests on. Read them before you add one, so nothing is listed twice.', parameters: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'done', 'dismissed'] } } } };
const FINISH: ToolSpec = {
  name: 'finish_deadline',
  description: 'Mark a deadline done or dismissed. This is the person\'s word, not a fact the platform can see: quote the exact words in which they said it was paid, filed or no longer needed. Never mark one done on your own.',
  parameters: { type: 'object', properties: { id: { type: 'string', description: 'the id after deadline: in its ref' }, status: { type: 'string', enum: ['done', 'dismissed'] }, note: { type: 'string' }, quotes: SRC.quotes }, required: ['id', 'status', 'quotes'] },
};
const COST: ToolSpec = {
  name: 'record_cost',
  description: `Record a cost or a bill the business has had: kind ${MONEY_KINDS.filter((k) => k === 'cost' || k === 'bill').join(' or ')}, the amount in normal units (12.50), its three-letter currency, the date YYYY-MM-DD, who it was to. It must rest on the person's exact words (quotes) or a document or record you read (basis).`,
  parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['cost', 'bill'] }, amount: { type: 'number' }, currency: { type: 'string' }, date: { type: 'string' }, party: { type: 'string' }, note: { type: 'string' }, ...SRC }, required: ['kind', 'amount', 'currency', 'date'] },
};
const MONEY: ToolSpec = { name: 'list_money', description: 'Money in and out over the last days (default 30), from records only: payments seen in the payment service, costs and bills, and what is overdue or due soon. Never estimate; say what is missing.', parameters: { type: 'object', properties: { days: { type: 'number' } } } };
const PAYMENTS: ToolSpec = { name: 'read_payments', description: 'Read the latest payments, refunds, payouts and fees from the payment service (Stripe), read only, into the money records. Says plainly if no key is set or the key is refused. Nothing is paid or changed there.', parameters: { type: 'object', properties: {} } };

const day = (n: number) => `${n === 0 ? 'today' : n > 0 ? `in ${n} day${n === 1 ? '' : 's'}` : `${-n} day${n === -1 ? '' : 's'} ago`}`;
const away = (due: string, now: Date) => Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`)) / 86_400_000);

async function run(name: string, a: Actor, thread: string | null | undefined, seen: Set<string>, args: Record<string, unknown>, now = new Date()): Promise<string> {
  if (!(await accountingOn(a))) return OFF;
  try {
    if (name === 'save_deadline') {
      const s = await sourcesFor(a, thread, seen, args);
      if ('error' in s) return `Not saved. ${s.error}`;
      const id = await addDeadline(a, { title: str(args.title, 200), kind: str(args.kind, 20), dueOn: str(args.due_on, 10), owedTo: str(args.owed_to, 200), amount: num(args.amount), currency: str(args.currency, 3), source: s.refs[0], by: 'agent:accounting' });
      seen.add(`deadline:${id}`);
      return `Saved [deadline:${id}]. The Inbox will raise it before it is due, and again if it is missed. Nothing was paid or filed.`;
    }
    if (name === 'list_deadlines') {
      const st = ['open', 'done', 'dismissed'].includes(str(args.status, 10)) ? str(args.status, 10) as 'open' : 'open';
      const rows = await listDeadlines(a, st);
      for (const d of rows) seen.add(`deadline:${d.id}`);
      return rows.map((d) => `[deadline:${d.id}] ${ymd(d.due_on)} (${day(away(ymd(d.due_on), now))}) ${d.kind}: ${d.title}${d.owed_to ? `, to ${d.owed_to}` : ''}${d.amount_minor !== null && d.currency ? `, ${fromMinor(d.amount_minor, d.currency)} ${d.currency}` : ''} [rests on ${d.source}]${d.status !== 'open' ? ` (${d.status}${d.decided_by ? ` by ${d.decided_by}` : ''})` : ''}`).join('\n') || `No ${st} deadlines.`;
    }
    if (name === 'finish_deadline') {
      const s = await sourcesFor(a, thread, seen, { quotes: args.quotes });
      if ('error' in s) return `Not changed. ${s.error}`;
      const id = str(args.id, 80).replace(/^\[|\]$/g, '').replace(/^deadline:/, '');
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return 'Error: no deadline has that id.';
      await closeDeadline(a, id, str(args.status, 10) === 'dismissed' ? 'dismissed' : 'done', 'agent:accounting (the person\'s word)', s.refs[0], str(args.note));
      return `Marked ${str(args.status, 10) === 'dismissed' ? 'dismissed' : 'done'}, on the person's word. The platform cannot see whether it was paid or filed.`;
    }
    if (name === 'record_cost') {
      if (!['cost', 'bill'].includes(str(args.kind, 10))) return 'Error: only a cost or a bill can be recorded from words. Money that came in is only ever read from the payment service.';
      const s = await sourcesFor(a, thread, seen, args);
      if ('error' in s) return `Not saved. ${s.error}`;
      const id = await addMoney(a, { kind: str(args.kind, 10), amount: num(args.amount), currency: str(args.currency, 3), occurredOn: str(args.date, 10), party: str(args.party, 200), note: str(args.note), source: s.refs[0], by: 'agent:accounting' });
      seen.add(`money_record:${id}`);
      return `Recorded [money_record:${id}].`;
    }
    if (name === 'list_money') {
      const v = await moneyView(a, Math.min(Math.max(num(args.days) ?? 30, 1), 365), now);
      for (const r of v.records) seen.add(`money_record:${r.id}`);
      const totals = Object.entries(v.totals).map(([c, t]) => `${c}: in ${fromMinor(t.in, c)}, out ${fromMinor(t.out, c)}`).join('; ') || 'no records in this time';
      return `Last ${v.days} days, from records only: ${totals}. Open deadlines ${v.open.length}, overdue ${v.overdue.length}, due within a week ${v.soon.length}.\n`
        + v.records.slice(0, 25).map((r) => `[money_record:${r.id}] ${ymd(r.occurred_on)} ${r.kind} ${fromMinor(r.amount_minor, r.currency)} ${r.currency}${r.party ? `, ${r.party}` : ''} [rests on ${r.source}]`).join('\n');
    }
    if (name === 'read_payments') {
      const r = await syncStripe(a);
      return `Read from Stripe, read only: ${r.added} new record(s), ${r.seen} looked at, ${r.skipped} of a kind that is not kept. Nothing was paid or changed there.`;
    }
  } catch (e) { if (e instanceof AccountError) return `Error: ${e.message}`; throw e; }
  return 'Error: unknown tool.';
}

const SPECS = [DEADLINE, LIST_D, FINISH, COST, MONEY, PAYMENTS];
export const ACCOUNTING_TOOLS: Tool[] = SPECS.map((spec) => ({ spec, run: (args, c: Ctx) => run(spec.name, c.a, c.task.thread_id, c.seen, args) }));
export const CHAT_ACCOUNTING_TOOLS: ChatTool[] = SPECS.map((spec) => ({ spec, run: (args, c: ToolCtx) => run(spec.name, c.a, c.threadId, c.seen, args) }));
export { run as runAccountingTool };
