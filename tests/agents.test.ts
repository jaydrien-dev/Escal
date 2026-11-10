import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { agentChat } from '../agents/chat.ts';
import { AGENTS, AgentPausedError, listOutputs, pausedAgents, setAgentPaused } from '../agents/core.ts';
import { checkDocument, proposeFiling, trackDeadlines, addReminder } from '../agents/admin.ts';
import { checkConfirmation, orderStatus } from '../agents/ops.ts';
import { draftBrief, draftContent } from '../agents/marketing.ts';
import { draftQuote, intakeEnquiry, releaseQuote, setMarginThreshold } from '../agents/sales.ts';
import { draftReply, NOT_IN_KB, triage } from '../agents/service.ts';
import type { Writer } from '../agents/writer.ts';
import { approve, reject } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { extractDocument } from '../extraction/extract.ts';
import { ingest } from '../ingestion/ingest.ts';
import { addItem, approveItem } from '../memory/memory.ts';
import { randomUUID } from 'node:crypto';
import { fixture, fixtureAssist, seedQuote, storage } from './fixtures.ts';
import { allowPrivacy, addMember, appDb, org } from './helpers.ts';

// Stands in for Jev. Risk tier from the field; triage from the words; relevance from the topic.
const jevRaw: Jev = {
  threshold: 0.7,
  client: {
    async call(state, qs) {
      const q = qs.q as JevQuestion;
      const s = state as Record<string, string | undefined>;
      if (q.type === 'noul') return { model: 'jev-test-1', answers: { q: { type: 'noul', noul: s.topic === 'returns' ? 0.9 : 0.1 } } };
      const keys = Object.keys(q.criteria);
      const choice = keys.includes('money') ? (s.field === 'price' ? 'money' : 'general')
        : keys.includes('complaint') ? (/broken/.test(s.text ?? '') ? 'complaint' : 'question') : keys[0];
      return { model: 'jev-test-1', answers: { q: { type: 'choice', choice, confidence: 0.95 } } };
    },
  },
};
const jev = allowPrivacy(jevRaw);
const down: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('connect ETIMEDOUT'); } } };

function writerStub(reply: string): Writer & { calls: string[] } {
  const calls: string[] = [];
  return { model: 'test-model', promptVersion: 'test-w1', calls, async write(_i, input) { calls.push(input); return reply; } };
}

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  return { db, admin, emp: await authenticate(db, e.token), st: storage() };
}
type S = Awaited<ReturnType<typeof setup>>;

// Adds a fact and has the admin approve it, so it is current and verified.
async function fact(s: S, key: string, field: string, value: unknown, over: object = {}) {
  const r = await addItem(s.admin, jev, { type: 'fact', entityKey: key, field, value, sourceReference: 'source_document:test#line 1', ...over });
  await approveItem(s.admin, r.inboxId!);
  return r.id;
}
const client = async (s: S) => {
  const id = randomUUID();
  await s.admin.dal.insert('counterparties', { id, type: 'client', name: 'Client One' });
  return id;
};
// A price row, as the research agent would keep it. Cost 10 unless said otherwise.
const price = async (s: S, item = 'WIDGET', value = 10, over: object = {}) => {
  const cp = randomUUID(), id = randomUUID();
  await s.admin.dal.insert('counterparties', { id: cp, type: 'supplier', name: `Supplier ${id.slice(0, 4)}` });
  await s.admin.dal.insert('prices', { id, counterparty_id: cp, item, value, currency: 'USD', unit: 'unit', source_reference: 'seed#1', ...over });
  return id;
};
const quoteFor = async (s: S, markup: number) => {
  const p = await price(s);
  const c = await client(s);
  const r = await draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET', priceId: p, quantity: 10, markup }] });
  return { p, c, r };
};

// --- Each agent runs on synthetic data ------------------------------------------------------------

test('ops: checks an order confirmation and reports where the order stands', async () => {
  const s = await setup();
  await seedQuote(s.admin, 4.2, 4.2);
  const doc = await ingest(s.admin, s.st, { filename: 'order-confirmation.eml', bytes: fixture('order-confirmation.eml') });
  const r = await checkConfirmation(s.admin, s.st, fixtureAssist(s.admin), doc.id);
  expect(r.orders[0].status).toBe('mismatch');
  const ref = r.orders[0].orderReference;
  expect((await orderStatus(s.admin, ref)).text).toMatch(/does not match.*A person has been asked/);
  await reject(s.admin, r.orders[0].approvalId!, 'checked with supplier');
  expect((await orderStatus(s.admin, ref)).text).toMatch(/has been decided/);
  expect((await orderStatus(s.admin, 'NO-SUCH')).text).toMatch(/no order confirmation on file/);
  const out = (await listOutputs(s.admin, 'builder')) as { kind: string; model_version: string }[];
  expect(out.map((o) => o.kind)).toContain('order_confirmation_check');
});

test('sales: intake notes items without a price; a quote is a draft with a card until approved', async () => {
  const s = await setup();
  const c = await client(s);
  const p = await price(s);
  const e = await intakeEnquiry(s.emp, { clientId: c, items: [{ item: 'WIDGET', quantity: 5 }, { item: 'GADGET' }], sourceRef: 'source_document:enq#line 1' });
  expect(e.missingPrice).toEqual(['GADGET']);
  await setMarginThreshold(s.admin, 0.1);
  const q = await draftQuote(s.emp, { clientId: c, enquiryId: e.enquiryId, lines: [{ item: 'WIDGET', priceId: p, quantity: 5, markup: 0.5 }] }); // an employee quotes
  if (q.status !== 'drafted') throw new Error('expected a draft');
  const [row] = await s.admin.dal.find<{ status: string; margin: string; items: { price_id: string; cost: number; sell: number }[] }>('quotes', { id: q.quoteId });
  expect(row.status).toBe('draft');
  expect(Number(row.margin)).toBeCloseTo(0.5); // 50% over cost
  expect(row.items[0]).toMatchObject({ price_id: p, cost: 10, sell: 15 }); // the order check can find the price
  const [card] = await s.admin.dal.find<{ created_by: string }>('approvals', { id: q.approvalId });
  expect(card.created_by).toBe('agent:sales');
  await expect(releaseQuote(s.admin, q.quoteId)).rejects.toThrow('not been approved');
  await approve(s.admin, q.approvalId);
  await releaseQuote(s.admin, q.quoteId);
  expect((await s.admin.dal.find<{ status: string }>('quotes', { id: q.quoteId }))[0].status).toBe('approved'); // never 'sent'
  // no current price, no quote
  const none = await draftQuote(s.admin, { clientId: c, lines: [{ item: 'GADGET', priceId: randomUUID(), markup: 0.2 }] });
  expect(none).toEqual({ status: 'incomplete', problems: ['No price on file for GADGET.'] });
  expect(await s.admin.dal.find('quotes')).toHaveLength(1);
});

test('admin: document check, filing proposal, internal reminders, deadlines', async () => {
  const s = await setup();
  const doc = await ingest(s.admin, s.st, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  await extractDocument(s.admin, s.st, fixtureAssist(s.admin), doc.id);
  const check = await checkDocument(s.admin, doc.id);
  expect(check.ok).toBe(false);
  expect(check.problems.join(' ')).toMatch(/has not been checked yet/); // Jev has not scored it

  const f = await proposeFiling(s.admin, jev, doc.id, { 'Price lists': 'Supplier price lists', Other: 'Anything else' });
  expect(f.folder).toBe('Price lists');
  expect((await s.admin.dal.find<{ status: string }>('approvals', { id: f.approvalId }))[0].status).toBe('pending'); // filing is a record change
  const unsure = await proposeFiling(s.admin, down, doc.id, { Other: 'Anything else' });
  expect(unsure.folder).toBeNull();

  await fact(s, 'supplier-a/contract', 'renewal', 'annual', { validTo: '2026-11-10' });
  await fact(s, 'supplier-a/contract-2', 'renewal', 'annual', { validTo: '2027-06-01' });
  await price(s, 'WIDGET', 10, { valid_to: '2026-11-08' });
  await price(s, 'GADGET', 7, { valid_to: '2027-06-01' });
  const made = await trackDeadlines(s.admin, 14, new Date('2026-11-03T00:00:00Z'));
  expect(made).toHaveLength(2); // one fact, one price
  expect(await trackDeadlines(s.admin, 14, new Date('2026-11-03T00:00:00Z'))).toHaveLength(0); // once only
  const r = (await listOutputs(s.admin, 'admin') as { id: string; kind: string; approval_id: string | null }[]).find((o) => o.id === made[0])!;
  expect(r.approval_id).toBeNull(); // internal reminder: no approval, no send
  expect((await addReminder(s.admin, { text: 'Renew', due: '2026-12-01', sourceRef: 'memory_item:x' }, 'k1')).created).toBe(true);
  expect((await addReminder(s.admin, { text: 'Renew', due: '2026-12-01', sourceRef: 'memory_item:x' }, 'k1')).created).toBe(false);
});

test('customer service: triage, and replies drawn from the knowledge base', async () => {
  const s = await setup();
  const msg = { from: 'client@x.test', text: 'My order arrived broken', sourceRef: 'source_document:m1' };
  expect((await triage(s.admin, jev, msg)).category).toBe('complaint');
  const t = await triage(s.admin, down, msg);
  expect(t.category).toBeNull();
  expect(t.approvalId).toBeTruthy(); // a person tags it

  const id = await fact(s, 'kb/returns', 'returns', 'Items can be returned within 14 days of delivery.');
  const w = writerStub('Items can be returned within 14 days of delivery.');
  const hit = await draftReply(s.admin, jev, w, { from: 'client@x.test', text: 'What is your returns policy?', sourceRef: 'source_document:m2' });
  expect(hit.found).toBe(true);
  expect(hit.citations.map((c) => c.item_id)).toEqual([id]);
  expect(w.calls[0]).toContain('14 days');
  const use = await s.admin.dal.find<{ item_id: string; output_type: string }>('memory_usage', { item_id: id });
  expect(use).toEqual([expect.objectContaining({ output_type: 'reply_draft' })]);

  // not in the knowledge base: the draft says so, and the writer is never asked
  const w2 = writerStub('Yes, we ship everywhere.');
  const miss = await draftReply(s.admin, jev, w2, { from: 'client@x.test', text: 'Do you deliver by drone?', sourceRef: 'source_document:m3' });
  expect(miss).toMatchObject({ found: false, reply: NOT_IN_KB, citations: [] });
  expect(w2.calls).toHaveLength(0);
  // the writer itself finds the entries insufficient
  const w3 = writerStub('NOT_IN_KB');
  const unsure = await draftReply(s.admin, jev, w3, { from: 'client@x.test', text: 'What is your returns policy?', sourceRef: 'source_document:m4' });
  expect(unsure).toMatchObject({ found: false, reply: NOT_IN_KB, citations: [] });
  expect(await s.admin.dal.find('memory_usage', { item_id: id })).toHaveLength(1); // not recorded as used
  // Jev down: no draft is made from a guess
  const off = await draftReply(s.admin, down, w, { from: 'client@x.test', text: 'What is your returns policy?', sourceRef: 'source_document:m5' });
  expect(off).toMatchObject({ found: false, reply: null });
});

test('chat: every helper reads the whole business memory, current facts only, and the use is recorded', async () => {
  const s = await setup();
  const general = await fact(s, 'spring-promo', 'status', 'running until 30 June');
  const money = await fact(s, 'widget', 'price', 12);
  await addItem(s.admin, jev, { type: 'fact', entityKey: 'autumn-promo', field: 'status', value: 'planned', sourceReference: 'source_document:test#line 2' }); // proposed, never shown
  const ask = async (agent: 'marketing' | 'sales' | 'builder' | 'admin') => {
    const w = writerStub('ok');
    await agentChat(s.admin, agent, 'do we have any promo running?', w);
    return w.calls[0];
  };
  for (const agent of ['marketing', 'sales', 'builder', 'admin'] as const) {
    const seen = await ask(agent);
    expect(seen, agent).toContain('spring-promo status: "running until 30 June" [Verified]');
    expect(seen, agent).toContain('widget price: 12'); // money too: nothing is held back by the kind of helper
    expect(seen, agent).not.toContain('autumn-promo'); // a proposal is not on record
  }
  expect((await s.admin.dal.find<{ item_id: string; output_type: string }>('memory_usage', { item_id: general })).every((u) => u.output_type === 'chat_reply')).toBe(true);
  expect(await s.admin.dal.find('memory_usage', { item_id: money })).toHaveLength(4); // all four used it

  const empty = writerStub('ok');
  await agentChat((await setup()).admin, 'marketing', 'anything?', empty);
  expect(empty.calls[0]).toContain('nothing on record');
});

test('customer service never answers from restricted or unapproved entries', async () => {
  const s = await setup();
  const w = writerStub('whatever');
  await addItem(s.admin, jev, { type: 'fact', entityKey: 'kb/returns', field: 'returns', value: 'Not yet approved.', sourceReference: 'source_document:t#line 1' });
  const r = await draftReply(s.admin, jev, w, { from: 'c@x.test', text: 'What is your returns policy?', sourceRef: 'source_document:m1' });
  expect(r.found).toBe(false);
  expect(w.calls).toHaveLength(0);
});

test('marketing: brief and content drafts use brand notes and stay drafts', async () => {
  const s = await setup();
  const b = await fact(s, 'brand/voice', 'tone', 'Warm and plain. No exclamation marks.');
  const w = writerStub('A short brief.');
  const { briefId } = await draftBrief(s.admin, w, { goal: 'Win back lapsed clients', audience: 'Clients idle for 6 months' });
  expect(w.calls[0]).toContain('Warm and plain');
  const c = await draftContent(s.admin, writerStub('Hello again.'), briefId, 'email');
  expect(c.text).toBe('Hello again.');
  expect((await s.admin.dal.find('memory_usage', { item_id: b })).map((u) => (u as { output_type: string }).output_type).sort()).toEqual(['campaign_brief', 'content_draft']);
  expect(await s.admin.dal.find('approvals', { kind: 'change' })).toHaveLength(0); // nothing to approve: nothing leaves
});

// --- Margin check ----------------------------------------------------------------------------------

test('the margin check flags a quote below the tenant threshold', async () => {
  const s = await setup();
  await setMarginThreshold(s.admin, 0.25);
  const { p, c, r } = await quoteFor(s, 0.2); // cost 10, sell 12: 20% over cost
  if (r.status !== 'drafted') throw new Error('expected a draft');
  expect(r.check).toMatchObject({ status: 'below', threshold: 0.25 });
  expect(r.margin).toBeCloseTo(0.2);
  const [ap] = await s.admin.dal.find<{ proposal: { change: string; suggested_action: string } }>('approvals', { id: r.approvalId });
  expect(ap.proposal.change).toMatch(/BELOW the margin threshold/);
  expect(ap.proposal.suggested_action).toBe('reject');

  const ok = await draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET', priceId: p, markup: 0.5 }] });
  expect(ok).toMatchObject({ check: { status: 'ok' } });
  await setMarginThreshold(s.admin, 0.2); // exactly at the threshold is not below
  expect(await draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET', priceId: p, markup: 0.2 }] })).toMatchObject({ check: { status: 'ok' } });
});

test('without a threshold, a person judges the quote; the threshold must be a share', async () => {
  const s = await setup();
  const { r } = await quoteFor(s, 0.2);
  expect(r).toMatchObject({ status: 'drafted', check: { status: 'threshold_not_set' } });
  await expect(setMarginThreshold(s.admin, -0.1)).rejects.toThrow('cost price');
  await expect(setMarginThreshold(s.emp, 0.1)).rejects.toThrow('admin only');
});

test('a quote keeps the price and its source, warns about an ended price and refuses one not yet valid', async () => {
  const s = await setup();
  const c = await client(s);
  const old = await price(s, 'WIDGET', 10, { valid_to: '2026-10-01' });
  // An ended price stops the quote; only the quoter saying so on purpose lets it through, and then the card asks for an edit, not a tap.
  const stopped = await draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET', priceId: old, sell: 15 }] }, new Date('2026-11-03'));
  expect(stopped).toMatchObject({ status: 'incomplete' });
  expect(JSON.stringify(stopped)).toMatch(/ended on 2026-10-01.*accept the old one/);
  const q = await draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET', priceId: old, sell: 15, acceptEnded: true }] }, new Date('2026-11-03'));
  if (q.status !== 'drafted') throw new Error('expected a draft');
  expect(q.warnings.join(' ')).toMatch(/ended on 2026-10-01/);
  const [card] = await s.admin.dal.find<{ proposal: { suggested_action: string } }>('approvals', { id: q.approvalId });
  expect(card.proposal.suggested_action).toBe('edit');
  const [row] = await s.admin.dal.find<{ items: { price_id: string; price_source: string }[] }>('quotes', { id: q.quoteId });
  expect(row.items[0]).toMatchObject({ price_id: old, price_source: 'seed#1' });
  const future = await price(s, 'WIDGET', 10, { valid_from: '2026-12-01' });
  expect(await draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET', priceId: future, sell: 15 }] }, new Date('2026-11-03')))
    .toEqual({ status: 'incomplete', problems: ['The price for WIDGET is not valid until 2026-12-01.'] });
  const other = await org(s.db, 'b@x.test'); // another organisation's price does not exist here
  expect((await draftQuote(other.actor, { clientId: c, lines: [{ item: 'WIDGET', priceId: old, sell: 15 }] }).catch((e: Error) => e.message))).toBe('no such client');
});

test('an agent-made quote line carries the price id and cost the order check reads', async () => {
  const s = await setup();
  await seedQuote(s.admin, 4.2, 4.2);
  const [p] = await s.admin.dal.find<{ id: string; counterparty_id: string }>('prices');
  const c = (await s.admin.dal.find<{ id: string; type: string }>('counterparties')).find((x) => x.type === 'client')!.id;
  const q = await draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET-A', priceId: p.id, quantity: 100, markup: 0.2 }] });
  if (q.status !== 'drafted') throw new Error('expected a draft');
  const [row] = await s.admin.dal.find<{ items: { price_id: string; cost: number }[] }>('quotes', { id: q.quoteId });
  expect(row.items[0]).toMatchObject({ price_id: p.id, cost: 4.2 }); // the line the order check reads
});

// --- Versions, pausing, sending, isolation -----------------------------------------------------------

test('every output records its model, prompt and workflow, and is audited', async () => {
  const s = await setup();
  await fact(s, 'brand/voice', 'tone', 'Plain.');
  await draftBrief(s.admin, writerStub('Brief.'), { goal: 'g', audience: 'a' });
  await setMarginThreshold(s.admin, 0.1);
  await quoteFor(s, 0.5);
  const outs = (await listOutputs(s.admin)) as { kind: string; model_version: string; prompt_version: string; workflow_id: string }[];
  expect(outs.find((o) => o.kind === 'campaign_brief')).toMatchObject({ model_version: 'test-model', prompt_version: 'test-w1' });
  expect(outs.find((o) => o.kind === 'quote_draft')).toMatchObject({ model_version: 'none', prompt_version: 'none' });
  expect(outs.every((o) => o.workflow_id)).toBe(true);
  const audited = (await listAudit(s.admin.dal)).filter((x) => (x as { action: string }).action === 'agent.output') as unknown as { model_version: string; actor: string }[];
  expect(audited.map((x) => x.actor).sort()).toEqual(['agent:marketing', 'agent:sales']);
  expect(audited.find((x) => x.actor === 'agent:marketing')!.model_version).toBe('test-model');
});

test('a paused agent creates no new items; others carry on; only an admin can pause', async () => {
  const s = await setup();
  const c = await client(s);
  const p = await price(s);
  const count = async () => (await s.admin.dal.find('agent_outputs')).length + (await s.admin.dal.find('approvals')).length + (await s.admin.dal.find('quotes')).length;
  await expect(setAgentPaused(s.emp, 'sales', true)).rejects.toThrow('admin only');

  await setAgentPaused(s.admin, 'sales', true);
  expect(await pausedAgents(s.admin)).toEqual(['sales']);
  const before = await count();
  await expect(draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET', priceId: p, sell: 12 }] })).rejects.toBeInstanceOf(AgentPausedError);
  await expect(intakeEnquiry(s.admin, { clientId: c, items: [{ item: 'WIDGET' }], sourceRef: 's' })).rejects.toThrow('paused');
  expect(await count()).toBe(before);
  // the employee hits the same wall
  await expect(draftQuote(s.emp, { clientId: c, lines: [{ item: 'WIDGET', priceId: p, sell: 12 }] })).rejects.toThrow('paused');
  // other agents are unaffected
  await draftBrief(s.admin, writerStub('Brief.'), { goal: 'g', audience: 'a' });

  await setAgentPaused(s.admin, 'sales', false);
  expect(await pausedAgents(s.admin)).toEqual([]);
  expect((await draftQuote(s.admin, { clientId: c, lines: [{ item: 'WIDGET', priceId: p, sell: 12 }] })).status).toBe('drafted');
  expect((await listAudit(s.admin.dal)).map((x) => (x as { action: string }).action)).toContain('org.updated');
});

test('every agent function stops when its agent is paused', async () => {
  const s = await setup();
  for (const agent of AGENTS) await setAgentPaused(s.admin, agent, true);
  expect(await pausedAgents(s.admin)).toHaveLength(AGENTS.length);
  const c = randomUUID();
  const w = writerStub('x');
  const calls = [
    checkConfirmation(s.admin, s.st, fixtureAssist(s.admin), c), orderStatus(s.admin, 'X'),
    intakeEnquiry(s.admin, { clientId: c, items: [], sourceRef: 's' }), draftQuote(s.admin, { clientId: c, lines: [] }),
    checkDocument(s.admin, c), proposeFiling(s.admin, jev, c, {}), addReminder(s.admin, { text: 't', due: '2026-01-01', sourceRef: 's' }), trackDeadlines(s.admin, 1),
    triage(s.admin, jev, { from: 'f', text: 't', sourceRef: 's' }), draftReply(s.admin, jev, w, { from: 'f', text: 't', sourceRef: 's' }),
    draftBrief(s.admin, w, { goal: 'g', audience: 'a' }), draftContent(s.admin, w, c, 'email'),
  ];
  for (const r of await Promise.allSettled(calls)) expect(r.status === 'rejected' && r.reason instanceof AgentPausedError).toBe(true);
  expect(w.calls).toHaveLength(0);
  expect(await s.admin.dal.find('agent_outputs')).toHaveLength(0);
});

test('no code path from any agent to a send without approval', async () => {
  // 1. Static: the agents folder imports no connector or sender, never marks anything sent, and only the
  //    model module (llm.ts) talks to the network.
  const dir = join(import.meta.dirname, '..', 'agents');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
    const src = readFileSync(join(dir, f), 'utf8').replace(/\/\/.*$/gm, '');
    expect(src, f).not.toMatch(/integrations\/|markOutputSent|third_party_send|whatsapp|stepType: 'send'|status: 'sent'|nodemailer|smtp/i);
    if (f !== 'writer.ts' && f !== 'llm.ts') expect(src, f).not.toMatch(/\bfetch\(/);
  }
  // 2. Behaviour: after every agent has run, nothing is sent, nothing is marked sent, and every card is waiting.
  const s = await setup();
  await setMarginThreshold(s.admin, 0.1);
  await quoteFor(s, 0.5);
  await fact(s, 'kb/returns', 'returns', '14 days.');
  await draftReply(s.admin, jev, writerStub('14 days.'), { from: 'c', text: 'What is your returns policy?', sourceRef: 'source_document:m1' });
  await draftBrief(s.admin, writerStub('B'), { goal: 'g', audience: 'a' });
  const agentCards = (await s.admin.dal.find<{ status: string; created_by: string; step_type: string }>('approvals')).filter((x) => x.created_by.startsWith('agent:'));
  expect(agentCards.length).toBeGreaterThan(0);
  expect(agentCards.every((x) => x.status === 'pending' && x.step_type !== 'send')).toBe(true);
  expect((await s.admin.dal.find<{ status: string }>('quotes')).every((q) => q.status === 'draft')).toBe(true);
  expect((await s.admin.dal.find<{ output_sent: boolean }>('memory_usage')).some((u) => u.output_sent)).toBe(false);
});

test('agent outputs are tenant-isolated and cannot be changed or deleted', async () => {
  const s = await setup();
  await draftBrief(s.admin, writerStub('B'), { goal: 'g', audience: 'a' });
  const other = await org(s.db, 'b@x.test');
  expect(await listOutputs(other.actor)).toHaveLength(0);
  expect(await pausedAgents(other.actor)).toEqual([]);
  await expect(s.db.query('UPDATE agent_outputs SET kind = $1', ['x'])).rejects.toThrow();
  await expect(s.db.query('DELETE FROM agent_outputs')).rejects.toThrow();
});

test('there is no default threshold; the quoter can set one for their quote', async () => {
  const s = await setup();
  const p = await price(s);
  const c = await client(s);
  const line = [{ item: 'WIDGET', priceId: p, markup: 0.2 }];
  expect(await draftQuote(s.emp, { clientId: c, lines: line })).toMatchObject({ check: { status: 'threshold_not_set', threshold: null } });
  const low = await draftQuote(s.emp, { clientId: c, lines: line, threshold: 0.3 });
  expect(low).toMatchObject({ check: { status: 'below', threshold: 0.3 } });
  const [card] = await s.admin.dal.find<{ proposal: { change: string } }>('approvals', { id: (low as { approvalId: string }).approvalId });
  expect(card.proposal.change).toMatch(/set by the quoter/);
  await setMarginThreshold(s.admin, 0.5); // the organisation setting; the quoter's value wins
  expect(await draftQuote(s.emp, { clientId: c, lines: line, threshold: 0.1 })).toMatchObject({ check: { status: 'ok', threshold: 0.1 } });
  expect(await draftQuote(s.emp, { clientId: c, lines: line })).toMatchObject({ check: { status: 'below', threshold: 0.5 } });
  await expect(draftQuote(s.emp, { clientId: c, lines: line, threshold: -1 })).rejects.toThrow('cost price');
});
