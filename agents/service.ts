import { AccountError, type Actor } from '../accounts/accounts.ts';
import { decide, type Jev } from '../decisions/jev.ts';
import { listItems } from '../memory/memory.ts';
import { emit, gate, NONE, type Card } from './core.ts';
import type { Writer } from './writer.ts';

// Customer service (spec 6): message triage, reply drafts, answers from the tenant's knowledge base only.
// The knowledge base is the current, unrestricted facts whose key starts with `kb/`: the field is the topic
// and the value is the answer text. Replies are drafts. Nothing is sent from here.

export const TRIAGE_LABELS: Record<string, string> = {
  question: 'A question the business could answer from its own information',
  order_status: 'A request for news about an order that was placed',
  quote_request: 'A request for a price or a quote',
  complaint: 'A complaint or a report that something went wrong',
  other: 'Anything else',
};
export interface Message { from: string; text: string; sourceRef: string }
const link = (ref: string) => `/sources/${ref.split(':')[1] ?? ref}`;
const source = (m: Message) => ({ type: 'message', ref: m.sourceRef, link: link(m.sourceRef) });

// Jev tags the message (internal tag, no approval). If Jev cannot decide, a person does, through a card.
export async function triage(a: Actor, jev: Jev, m: Message) {
  await gate(a, 'customer_service');
  if (!m.sourceRef.trim()) throw new AccountError('a message needs a source');
  const d = await decide(a, jev, 'routing', { type: 'choice', instructions: 'What is this client message about?', criteria: TRIAGE_LABELS }, { text: m.text.slice(0, 1500) });
  const out = await emit(a, 'customer_service', {
    kind: 'triage', v: NONE, content: { from: m.from, source: m.sourceRef, category: d.ok ? d.label : null, reason: d.ok ? null : d.reason },
    card: d.ok ? undefined : {
      step: 'triage', stepType: 'route', change: `What is the message from ${m.from} about? ${d.reason}`, before: null, after: d.label ?? null, source: source(m),
      confidence: { score: d.confidence ?? 'pending', reason: d.reason }, suggested_action: 'edit',
    },
  });
  return { category: d.ok ? d.label : null, reason: d.ok ? null : d.reason, outputId: out.id, approvalId: out.approvalId };
}

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
const MAX_CANDIDATES = 3;
export const NOT_IN_KB = 'I could not find the answer to this in our knowledge base, so I cannot answer it yet. A member of the team will follow up.';

// Finds knowledge-base entries that answer the question (word overlap to shortlist, then Jev decides each one),
// and has the writer answer from those entries only. No entry, or a writer that cannot answer from them: the draft
// says so. The draft always goes to a person's card, with the entries it came from.
export async function draftReply(a: Actor, jev: Jev, writer: Writer, m: Message) {
  await gate(a, 'customer_service');
  if (!m.sourceRef.trim()) throw new AccountError('a message needs a source');
  const q = words(m.text);
  const kb = (await listItems(a, { type: 'fact', status: 'current' })).filter((i) => !i.restricted && i.entity_key?.startsWith('kb/'));
  const shortlist = kb
    .map((i) => ({ i, n: [...words(`${i.field} ${String(i.value)}`)].filter((w) => q.has(w)).length }))
    .filter((x) => x.n > 0).sort((x, y) => y.n - x.n).slice(0, MAX_CANDIDATES);
  const hits: typeof kb = [];
  let down: string | undefined;
  for (const { i } of shortlist) {
    const d = await decide(a, jev, 'confidence', { type: 'noul', instructions: 'Does this knowledge-base entry answer the question?' },
      { question: m.text.slice(0, 1500), topic: i.field, answer: String(i.value) });
    if (d.ok) hits.push(i); else if (d.unavailable) { down = d.reason; break; }
  }
  let reply = NOT_IN_KB, used = hits, v = NONE;
  if (down) {
    // Jev is down: no draft is made from a guess. A person handles the message.
    const out = await emit(a, 'customer_service', {
      kind: 'reply_draft', v: NONE, content: { source: m.sourceRef, found: false, reply: null, citations: [], reason: down },
      card: {
        step: 'reply_review', stepType: 'route', change: `A reply to ${m.from} could not be prepared. ${down}`, before: null, after: null, source: source(m),
        confidence: { score: 'pending', reason: down }, suggested_action: 'edit',
      },
    });
    return { found: false as const, reply: null, citations: [], outputId: out.id, approvalId: out.approvalId! };
  }
  if (hits.length) {
    const text = await writer.write(
      'You answer a client message for a business. Use ONLY the knowledge-base entries given. Do not add facts, prices, dates or promises that are not in them. '
      + 'If they do not answer the question, reply with exactly NOT_IN_KB. Write a short, polite plain-text reply.',
      `Message:\n${m.text}\n\nKnowledge-base entries:\n${hits.map((h, n) => `${n + 1}. ${h.field}: ${String(h.value)}`).join('\n')}`,
    );
    v = { model: writer.model, prompt: writer.promptVersion };
    if (text && text.trim() !== 'NOT_IN_KB') reply = text; else used = [];
  }
  const found = used.length > 0;
  const citations = used.map((h) => ({ item_id: h.id, topic: h.field, label: h.trust_label }));
  const card: Card = {
    step: 'reply_review', stepType: 'draft', before: null, after: reply, source: source(m), suggested_action: found ? 'approve' : 'edit',
    change: found
      ? `Reply to ${m.from}, based on: ${citations.map((c) => `${c.topic} (${c.label})`).join('; ')}.`
      : `Reply to ${m.from}. The answer is not in the knowledge base, so the draft says so.`,
    confidence: { score: 'pending', reason: found ? `Each entry was judged relevant by Jev; the wording was written by a model from those entries only.` : 'No knowledge-base entry answers this.' },
  };
  const out = await emit(a, 'customer_service', {
    kind: 'reply_draft', v, memoryItemIds: used.map((h) => h.id), card,
    content: { source: m.sourceRef, found, reply, citations },
  });
  return { found, reply, citations, outputId: out.id, approvalId: out.approvalId! };
}
