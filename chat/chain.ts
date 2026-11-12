import type { Actor } from '../accounts/accounts.ts';
import { allPaused } from '../agents/core.ts';
import { appendAudit } from '../audit/audit.ts';
import { MAX_PAYMENT_REMINDERS, PAYMENT_REMIND_AFTER_DAYS } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { onStageMoved } from './jobs.ts';
import { preparePaymentRequest, prepareMessage, proposeSupplierOrders } from './session.ts';

// The order-to-cash chain (founder, 13 Nov 2026): the next step is PREPARED as soon as the last one is done, so a person only has to approve it.
//   Confirmed  -> one order per supplier, from the approved quote (each a preview in the client's chat)
//   Delivered  -> the payment request
//   still Delivered, unpaid, N days after the request -> a reminder (at most twice)
// Every step is a preview with the usual card and one button: nothing is sent or changed by the chain itself, and "Paid" stays the team's mark. It runs when a person
// moves a client, and again on the one-minute sweep for moves made by evidence. The big red button stops it. It never repeats a step it already prepared.
const system = (dal: TenantDal) => ({ dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;
const DAY = 86_400_000;

async function threadOf(dal: TenantDal, clientId: string): Promise<string | undefined> {
  return (await dal.find<{ id: string }>('chat_threads', { client_id: clientId }))[0]?.id;
}
async function done(dal: TenantDal, action: string, clientId: string): Promise<{ at: Date | string; after: { at?: string } | null }[]> {
  return dal.find<{ at: Date | string; after: { at?: string } | null }>('audit_log', { action, entity: `counterparty:${clientId}` });
}

// What a client's stage calls for. Returns how many previews it prepared.
export async function advance(a: Actor, clientId: string, stage: string, now = new Date()): Promise<number> {
  if (await allPaused(a.dal)) return 0;
  const threadId = await threadOf(a.dal, clientId);
  if (!threadId) return 0;
  let n = 0;
  if (stage === 'Confirmed') n += await proposeSupplierOrders(a, threadId, true);
  if (stage === 'Delivered') {
    if (!(await done(a.dal, 'chain.payment_request_prepared', clientId)).length && (await preparePaymentRequest(a, threadId))) n++;
    else {
      const asked = (await done(a.dal, 'chain.payment_request_prepared', clientId)).map((e) => +new Date(e.at));
      const reminded = await done(a.dal, 'chain.payment_reminder_prepared', clientId);
      const last = Math.max(...asked, ...reminded.map((e) => +new Date(e.after?.at ?? e.at)));
      if (asked.length && reminded.length < MAX_PAYMENT_REMINDERS && now.getTime() - last >= PAYMENT_REMIND_AFTER_DAYS * DAY) {
        await prepareMessage(a, threadId, 'reminder');
        await appendAudit(a.dal, { actor: 'agent:sales', action: 'chain.payment_reminder_prepared', entity: `counterparty:${clientId}`, after: { at: now.toISOString() } });
        n++;
      }
    }
  }
  return n;
}

// For the one-minute sweep: every client is looked at once, so a move made by evidence (or while the platform was paused) is caught up.
export async function sweepChain(dal: TenantDal, now = new Date()): Promise<number> {
  if (await allPaused(dal)) return 0;
  const a = system(dal);
  let n = 0;
  for (const c of await dal.find<{ id: string; stage: string | null }>('counterparties', { type: 'client' })) if (c.stage === 'Confirmed' || c.stage === 'Delivered') n += await advance(a, c.id, c.stage, now);
  return n;
}
const lastSweep = new Map<string, number>();
export async function sweepChainOften(dal: TenantDal, now = new Date()): Promise<number> {
  if (now.getTime() - (lastSweep.get(dal.tenantId) ?? 0) < 3_600_000) return 0;
  lastSweep.set(dal.tenantId, now.getTime());
  return sweepChain(dal, now);
}
onStageMoved((a, clientId, stage) => advance(a, clientId, stage).then(() => undefined));
