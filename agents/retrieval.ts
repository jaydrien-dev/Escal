import type { Actor } from '../accounts/accounts.ts';
import type { Storage } from '../extraction/extract.ts';
import { indexSome } from '../ingestion/chunks.ts';
import { isExpired, listItems, type Item } from '../memory/memory.ts';
import { privacyOn } from '../memory/privacy.ts';

// Finding the right context for a request (founder, 11 Nov 2026: "top-tier context"). Instead of handing a helper the first twenty facts, the request
// is turned into search terms and ranked against everything the business has: facts and observations (by key, field and value), prices (by item),
// and the text of every stored document, in passages. Every hit carries the [ref] it can be cited by. What a person may not see (a restricted item, an
// archived or withheld document) is never returned: the same visibility rules as everywhere else apply.

const STOP = new Set(('the and for are but not you your was were with that this have has had from they them their what when where which who whom how why can could would should will shall may might '
  + 'about into onto over under than then there here out all any some more most other such only own same too very just also its our ours his her him she let get got did does done make made please tell give show find '
  + 'need want like know see say said ask asked one two three yes okay sure thanks thank hello dear regards kind best').split(' '));

export function queryTerms(text: string, max = 14): string[] {
  const seen = new Set<string>();
  for (const w of text.toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []) {
    const t = w.replace(/^[-_]+|[-_]+$/g, '');
    if (t.length < 3 || STOP.has(t) || /^\d{1,2}$/.test(t)) continue;
    seen.add(t);
  }
  // Codes with a dash (WIDGET-A) are the strongest hints: they go first.
  return [...seen].sort((x, y) => Number(y.includes('-')) - Number(x.includes('-')) || y.length - x.length).slice(0, max);
}

export interface Hit { kind: 'record' | 'price' | 'passage'; ref: string; text: string; rank: number }

const show = (i: Item & { trust_label: string }) => `${i.entity_key ?? i.type} ${i.field ?? ''}: ${typeof i.value === 'string' ? i.value : JSON.stringify(i.value)}${i.unit ? ` ${i.unit}` : ''}${i.currency ? ` ${i.currency}` : ''} [${i.trust_label}]`.replace(/\s+/g, ' ');

export async function retrieve(a: Actor, st: Storage | undefined, text: string, o: { records?: number; passages?: number; prices?: number; scope?: string } = {}): Promise<Hit[]> {
  const terms = queryTerms(text);
  if (!terms.length) return [];
  const hits: Hit[] = [];
  // 1. facts and notes
  for (const { id, rank } of await a.dal.searchMemoryIds(terms, (o.records ?? 8) * 3)) {
    const [i] = await listItems(a, { id }, o.scope);
    if (!i || i.status !== 'current' || isExpired(i) || !['fact', 'observation'].includes(i.type)) continue;
    hits.push({ kind: 'record', ref: `memory_item:${i.id}`, text: show(i), rank });
    if (hits.filter((h) => h.kind === 'record').length >= (o.records ?? 8)) break;
  }
  // 2. prices (by item)
  const prices = (await a.dal.find<{ id: string; item: string; value: string | number; currency: string; unit: string | null; valid_from: Date | string | null; valid_to: Date | string | null }>('prices'))
    .map((p) => ({ p, n: terms.filter((t) => p.item.toLowerCase().includes(t)).length })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n).slice(0, o.prices ?? 6);
  for (const { p, n } of prices) hits.push({ kind: 'price', ref: `price:${p.id}`, text: `${p.item}: ${p.value} ${p.currency}${p.unit ? ` per ${p.unit}` : ''}${p.valid_from ? ` from ${String(p.valid_from).slice(0, 10)}` : ''}${p.valid_to ? ` until ${String(p.valid_to).slice(0, 10)}` : ''}`, rank: n });
  // 3. passages of stored documents
  if (st) await indexSome(a, st, 3);
  const names = new Map<string, { name: string; ok: boolean }>();
  for (const c of await a.dal.searchChunks(terms, (o.passages ?? 4) * 3)) {
    if (!names.has(c.document_id)) {
      const [d] = await a.dal.find<{ filename: string | null }>('source_documents', { id: c.document_id });
      const items = await a.dal.find<{ status: string; type: string; restricted: boolean; author: string }>('memory_items', { document_id: c.document_id });
      // An archived or withheld document is not used, and a restricted one only by whoever may see it (the same rule as listing it).
      names.set(c.document_id, { name: d?.filename ?? 'a document', ok: !items.some((i) => i.type === 'document' && (['retired', 'withheld', 'rejected'].includes(i.status) || (privacyOn() && i.restricted && a.role !== 'admin' && i.author !== a.profileId))) });
    }
    const doc = names.get(c.document_id)!;
    if (!doc.ok) continue;
    const last = c.first_line + c.body.split('\n').length - 1;
    hits.push({ kind: 'passage', ref: `source_document:${c.document_id}#${last > c.first_line ? `lines-${c.first_line}-${last}` : `line-${c.first_line}`}`, text: `(${doc.name}) ${c.body.replace(/\n/g, ' / ').slice(0, 600)}`, rank: Number(c.rank) });
    if (hits.filter((h) => h.kind === 'passage').length >= (o.passages ?? 4)) break;
  }
  return hits;
}
