import type { Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { raiseAlert } from '../agents/loops.ts';
import { MAX_CHASES_PER_RUN, RENEW_WITHIN_DAYS } from '../config/asks.ts';
import { listItems } from '../memory/memory.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { prepareRenewal } from './session.ts';
import { hiddenByPrivacy } from '../memory/privacy.ts';

// Renew it before it lapses (founder, 14 Nov 2026), the Admin helper's: a contract, licence or agreement the business has on record (a current fact with an end date) that ends
// within RENEW_WITHIN_DAYS, or ended in the last month, gets a note asking to renew, once.
//  - With a CLIENT of that name: the note is a preview in that client's chat (fixed wording, no model), one tap in Today's plan.
//  - With a supplier, or nobody by that name: suppliers have no chat of their own, so the Inbox gets an alert with the suggested note as its text. Nothing is made final.
// What is read is only what the privacy rules let everyone see (a restricted fact is skipped), and the note says what the fact says: no date or name is invented.
const DAY = 86_400_000;
const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'admin', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export async function sweepRenewals(dal: TenantDal, now = new Date()): Promise<number> {
  if (await allPaused(dal)) return 0;
  const a = system(dal), today = day(now), from = day(new Date(now.getTime() - 30 * DAY)), until = day(new Date(now.getTime() + RENEW_WITHIN_DAYS * DAY));
  const items = (await listItems(a, { type: 'fact', status: 'current' })).filter((i) => i.valid_to && !hiddenByPrivacy(i) && i.entity_key && i.field && day(i.valid_to) >= from && day(i.valid_to) <= until);
  if (!items.length) return 0;
  const people = await dal.find<{ id: string; name: string; type: string }>('counterparties');
  const threads = await dal.find<{ id: string; client_id: string | null }>('chat_threads');
  const done = new Set((await dal.find<{ action: string; entity: string }>('audit_log')).filter((e) => e.action === 'admin.renewal_prepared').map((e) => e.entity));
  let n = 0;
  for (const i of items.sort((x, y) => +new Date(x.valid_to!) - +new Date(y.valid_to!))) {
    if (n >= MAX_CHASES_PER_RUN) break;
    const ends = day(i.valid_to!), who = people.find((p) => norm(p.name) === norm(i.entity_key!));
    const thread = who?.type === 'client' ? threads.find((t) => t.client_id === who.id) : undefined;
    if (thread) {
      if (done.has(`memory_item:${i.id}`)) continue;
      await prepareRenewal(a, thread.id, { itemId: i.id, field: i.field!, ends });
      n++;
    } else if (who) {
      const text = `Hello ${who.name},\n\nOur arrangement "${i.field}" ends on ${ends}. If you would like to continue it, please tell us and we will take care of the renewal. If anything should change, let us know.\n\nThank you.`;
      const raised = await raiseAlert(dal, { id: 'renewals', agent: 'admin' }, {
        key: `renew:${i.id}`, source: `counterparty:${who.id}`, lane: 'work', urgent: ends <= today, draft: text,
        summary: `${i.field} with ${who.name} ${ends < today ? 'ended' : 'ends'} on ${ends}`,
        reason: 'This is from what the business has on record. Here is a note you can send to ask to renew it (it is not sent for you), or let it end.',
      });
      if (raised) n++;
    }
  }
  return n;
}
const lastRun = new Map<string, number>();
export async function sweepRenewalsOften(dal: TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < 6 * 3_600_000) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return sweepRenewals(dal, now);
}
