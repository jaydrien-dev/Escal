import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { createApproval } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { extractDocument, type Assist, type Extraction, type Storage } from './extract.ts';

// Order confirmation check, spec section 2. The confirmed price must match the quote
// and the price used. Any mismatch becomes an approval item; nothing is closed or sent here.
// A quote line is what we pay and what we charge: the supplier price it was built on (cost, with the
// id of that price on file) and the marked-up price quoted to the customer (sell). Margin = sell - cost.
// How the markup is worked out belongs to quoting, not here. A line may also carry the quantity and
// the validity dates it assumed. Differences in those are mismatches. Differences in payment or
// delivery terms, and fields the confirmation does not state, are notes for the approver, not mismatches.
// Comparison is exact: no tolerance (a tolerance is a threshold for the founder to set).
interface QuoteItem { item: string; price_id?: string; cost: number; sell?: number; quantity?: number; valid_from?: string; valid_to?: string }
interface PriceRow { id: string; counterparty_id: string; value: string | number; currency: string; unit: string | null }

export interface OrderResult {
  orderId: string; orderReference: string; status: 'matched' | 'mismatch'; reasons: string[]; notes: string[]; approvalId?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const same = (x: number, y: number) => Math.abs(x - y) < 1e-9;

export async function checkOrderConfirmation(
  a: Actor, st: Storage, assist: Assist, documentId: string, workflowId: string,
): Promise<{ extraction: Extraction; orders: OrderResult[] }> {
  const extraction = await extractDocument(a, st, assist, documentId, 'order');
  const orders: OrderResult[] = [];
  for (const rec of extraction.records) {
    const f = rec.fields;
    const ref = String(f.order_reference.value);
    if ((await a.dal.find('order_confirmations', { order_reference: ref })).length) continue; // already checked
    const confirmed = Number(f.confirmed_price.value);
    const wanted = String(f.item.value);
    const quoteRef = f.quote_reference ? String(f.quote_reference.value) : null;
    const reasons: string[] = [];
    const notes: string[] = [];
    let quotePrice: number | undefined;
    let sellPrice: number | undefined;
    let priceOnFile: number | undefined;

    const [quote] = quoteRef && UUID.test(quoteRef)
      ? await a.dal.find<{ items: QuoteItem[] }>('quotes', { id: quoteRef })
      : [];
    if (!quote) reasons.push(quoteRef ? `No quote ${quoteRef} on file.` : 'The confirmation does not name a quote.');
    else {
      const line = quote.items.find((i) => i.item.toLowerCase() === wanted.toLowerCase());
      if (!line) reasons.push(`The quote has no line for ${wanted}.`);
      else {
        quotePrice = Number(line.cost);
        sellPrice = line.sell === undefined ? undefined : Number(line.sell);
        if (line.quantity !== undefined) {
          if (!f.quantity) notes.push('Quantity is not stated in the confirmation.');
          else if (!same(Number(f.quantity.value), Number(line.quantity))) reasons.push(`Confirmed quantity ${f.quantity.value} but the quote has ${line.quantity}.`);
        }
        for (const [k, label] of [['valid_from', 'start'], ['valid_to', 'end']] as const) {
          if (line[k] === undefined) continue;
          if (!f[k]) notes.push(`The ${label} date is not stated in the confirmation.`);
          else if (f[k].value !== line[k]) reasons.push(`Confirmed ${label} date ${f[k].value} but the quote has ${line[k]}.`);
        }
        if (!same(quotePrice, confirmed)) reasons.push(`Confirmed ${confirmed} but the quote was built on a supplier price of ${quotePrice}.`);
        const [price] = line.price_id ? await a.dal.find<PriceRow>('prices', { id: line.price_id }) : [];
        if (!price) reasons.push('The price used by the quote is not on file.');
        else {
          priceOnFile = Number(price.value);
          if (!same(priceOnFile, confirmed)) reasons.push(`Confirmed ${confirmed} but the price on file is ${priceOnFile}.`);
          if (price.currency !== f.currency.value) reasons.push(`Confirmed in ${f.currency.value} but the price on file is in ${price.currency}.`);
          const unit = f.unit ? String(f.unit.value).trim().toLowerCase() : null;
          if (unit && price.unit && unit !== price.unit.trim().toLowerCase()) reasons.push(`Confirmed ${f.unit.value} but the price on file is ${price.unit}.`);
          const [cp] = await a.dal.find<{ terms: Record<string, string> }>('counterparties', { id: price.counterparty_id });
          for (const [k, label] of [['payment_terms', 'Payment terms'], ['delivery_terms', 'Delivery terms']] as const) {
            const onFile = cp?.terms?.[k];
            if (!onFile) continue;
            if (!f[k]) notes.push(`${label} are not stated in the confirmation.`);
            else if (String(f[k].value).trim().toLowerCase() !== onFile.trim().toLowerCase()) notes.push(`${label}: the confirmation says ${f[k].value}, the supplier on file has ${onFile}.`);
          }
        }
      }
    }

    const loc = f.confirmed_price.source.location;
    const source = `source_document:${documentId}#${loc}`;
    const orderId = randomUUID();
    const status = reasons.length ? 'mismatch' : 'matched';
    await a.dal.insert('order_confirmations', {
      id: orderId, order_reference: ref, quote_reference: quoteRef, price_used: priceOnFile ?? quotePrice ?? null,
      confirmed_price: confirmed, unit: f.unit ? String(f.unit.value) : null, quantity: f.quantity ? Number(f.quantity.value) : null,
      valid_from: f.valid_from ? String(f.valid_from.value) : null, valid_to: f.valid_to ? String(f.valid_to.value) : null, status, source,
    });
    await appendAudit(a.dal, {
      actor: a.profileId, action: `order.${status}`, entity: `order:${orderId}`,
      after: { order_reference: ref, confirmed_price: confirmed, reasons, notes }, source, model_version: assist.model, prompt_version: assist.promptVersion,
    });
    // What the supplier's confirmed price does to our margin on this line, when the quote has a sell price.
    const margin = sellPrice === undefined || quotePrice === undefined ? undefined
      : { before: +(sellPrice - quotePrice).toFixed(6), after: +(sellPrice - confirmed).toFixed(6) };
    let approvalId: string | undefined;
    if (reasons.length) {
      approvalId = await createApproval(a.dal, {
        workflowId, step: 'confirmation_compare', stepType: 'compare', createdBy: 'agent:builder',
        modelVersion: assist.model, promptVersion: assist.promptVersion,
        proposal: {
          change: `Order ${ref} does not match: ${reasons.join(' ')}${margin ? ` Margin on this line moves from ${margin.before} to ${margin.after}.` : ''}${notes.length ? ` Also note: ${notes.join(' ')}` : ''}`,
          before: { quote_price: quotePrice ?? null, price_on_file: priceOnFile ?? null, sell_price: sellPrice ?? null, margin: margin?.before ?? null },
          after: { confirmed_price: confirmed, currency: f.currency.value, margin: margin?.after ?? null },
          source: { type: 'order_confirmation', ref: source, link: `/sources/${documentId}` },
          confidence: { score: 'pending', reason: 'Found by exact comparison; confidence scoring arrives with Jev (Session 4).' },
          suggested_action: 'edit',
        },
      });
    }
    orders.push({ orderId, orderReference: ref, status, reasons, notes, approvalId });
  }
  return { extraction, orders };
}
