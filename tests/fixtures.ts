import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Actor } from '../accounts/accounts.ts';
import type { Assist, AssistRequest, RawRecord, Storage } from '../extraction/extract.ts';

const DIR = join(import.meta.dirname, '..', 'fixtures', 'synthetic');
export const fixture = (name: string) => readFileSync(join(DIR, name));
export const storage = (): Storage => ({ root: mkdtempSync(join(tmpdir(), 'escal-')) });

// Stands in for claude-sonnet-5-5: replays `<file>.expected.json` (or `.order.json`) for the
// document being extracted, and records every request so tests can see what the assist was given.
export function fixtureAssist(a: Actor, over?: (name: string, recs: RawRecord[]) => RawRecord[]): Assist & { calls: AssistRequest[] } {
  const calls: AssistRequest[] = [];
  return {
    model: 'claude-sonnet-5-5', promptVersion: 'test', calls,
    async extract(req) {
      calls.push(req);
      const [doc] = await a.dal.find<{ filename: string }>('source_documents', { id: req.documentId });
      const file = join(DIR, `${doc.filename}.${req.target === 'order' ? 'order' : 'expected'}.json`);
      const recs: RawRecord[] = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
      return over ? over(doc.filename, recs) : recs;
    },
  };
}

export const FIXTURE_QUOTE_ID = '11111111-1111-4111-8111-111111111111';

// A quote for order-confirmation.eml: Supplier Alpha WIDGET-A, with the supplier price it was built on (cost),
// the price on file, and the price quoted to the customer (sell). Defaults match the fixture exactly.
export interface QuoteOpts {
  currency?: string; unit?: string; sell?: number; quantity?: number; valid_from?: string; valid_to?: string;
  terms?: Record<string, string>;
}
export async function seedQuote(a: Actor, quotePrice: number, priceOnFile: number, o: QuoteOpts = {}) {
  const cp = randomUUID(), price = randomUUID(), client = randomUUID();
  await a.dal.insert('counterparties', { id: cp, type: 'supplier', name: 'Supplier Alpha', terms: o.terms ?? { payment_terms: '14 days', delivery_terms: '7 days from order' } });
  await a.dal.insert('counterparties', { id: client, type: 'client', name: 'Client One' });
  await a.dal.insert('prices', { id: price, counterparty_id: cp, item: 'WIDGET-A', value: priceOnFile, currency: o.currency ?? 'USD', unit: o.unit ?? 'per unit', source_reference: 'seed#1' });
  await a.dal.insert('quotes', { id: FIXTURE_QUOTE_ID, client_id: client, items: [{
    item: 'WIDGET-A', price_id: price, cost: quotePrice, sell: o.sell ?? 5,
    quantity: o.quantity ?? 100, valid_from: o.valid_from ?? '2026-11-05', valid_to: o.valid_to ?? '2026-11-15',
  }] });
}
