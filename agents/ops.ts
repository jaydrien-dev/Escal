import type { Actor } from '../accounts/accounts.ts';
import { checkOrderConfirmation } from '../extraction/confirmation.ts';
import type { Assist, Storage } from '../extraction/extract.ts';
import { emit, gate } from './core.ts';

// The Builder's operations work (spec 6; this was the Ops agent until 6 Nov 2026): order confirmation checks and order status. Price watching is not here (D24):
// it exists only as a workflow the builder made and a customer approved.

// Compares a supplier's confirmation with the quote and the price used. Each mismatch is an approval
// card (made by the check); this adds the agent's own record of the run.
export async function checkConfirmation(a: Actor, st: Storage, assist: Assist, documentId: string) {
  const wf = await gate(a, 'builder');
  const r = await checkOrderConfirmation(a, st, assist, documentId, wf);
  const out = await emit(a, 'builder', {
    kind: 'order_confirmation_check', v: { model: assist.model, prompt: assist.promptVersion },
    content: { document_id: documentId, orders: r.orders.map((o) => ({ order: o.orderReference, status: o.status, approval_id: o.approvalId ?? null })) },
  });
  return { ...r, outputId: out.id };
}

// Where an order stands, in plain English, from what is on file. Read only.
export async function orderStatus(a: Actor, orderReference: string) {
  await gate(a, 'builder');
  const [o] = await a.dal.find<{ status: string; source: string; confirmed_price: string | null }>('order_confirmations', { order_reference: orderReference });
  let text = `There is no order confirmation on file for ${orderReference}.`;
  if (o) {
    const waiting = (await a.dal.find<{ status: string; proposal: { source: { ref: string } } }>('approvals'))
      .some((x) => (x.status === 'pending' || x.status === 'escalated') && x.proposal.source.ref === o.source);
    text = o.status === 'matched' ? `Order ${orderReference}: the confirmed price matches the quote and the price on file.`
      : waiting ? `Order ${orderReference}: the confirmation does not match the quote. A person has been asked to decide.`
      : `Order ${orderReference}: the confirmation did not match the quote, and the question has been decided.`;
  }
  const out = await emit(a, 'builder', { kind: 'order_status', content: { order: orderReference, text, found: !!o }, v: { model: 'none', prompt: 'none' } });
  return { text, outputId: out.id };
}
