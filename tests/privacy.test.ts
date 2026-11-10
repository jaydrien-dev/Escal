import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { createWorkflow } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { addItem, approveItem, correct, getFact, listCurrent, listItems, uploadDocument } from '../memory/memory.ts';
import { addRule, removeRule, rescan, setCategories, SWITCHABLE } from '../memory/privacy.ts';
import { addMember, appDb, asApp, asOwner, org } from './helpers.ts';
import { fixture, storage } from './fixtures.ts';

// Stands in for Jev. The privacy question is the one with an "allowed" option: a value containing BANK- is a bank detail,
// DRUGS- is a drug, SECRET- is covered by the organisation's first own rule. Anything else is allowed. `asked` records each option list.
const asked: string[][] = [];
function jevFor(sure = 0.95): Jev {
  return {
    threshold: 0.7,
    client: {
      async call(state, qs) {
        const q = qs.q as JevQuestion;
        const keys = q.type === 'choice' ? Object.keys(q.criteria) : [];
        if (!keys.includes('allowed')) return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: keys.includes('money') ? 'general' : keys[0], confidence: 0.95 } } };
        asked.push(keys);
        const text = JSON.stringify(state);
        const choice = /BANK-/.test(text) && keys.includes('bank') ? 'bank' : /DRUGS-/.test(text) ? 'drugs' : /SECRET-/.test(text) && keys.includes('custom_0') ? 'custom_0' : 'allowed';
        return { model: 'jev-test-1', answers: { q: { type: 'choice', choice, confidence: sure } } };
      },
    },
  };
}
const down: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('connect ETIMEDOUT'); } } };

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  return { db, admin, emp: await authenticate(db, e.token), st: storage() };
}
const fact = (field: string, value: unknown) => ({ type: 'fact' as const, entityKey: 'supplier-a', field, value, sourceReference: 'source_document:test#line 1' });
const everything = async (s: Awaited<ReturnType<typeof setup>>) => JSON.stringify([
  await listAudit(s.admin.dal), await s.admin.dal.find('jev_predictions'), await s.admin.dal.find('inbox_items'),
]);

test('a built-in category is kept out: nothing is stored, no card, no reply that says so, and the value is nowhere in the log', async () => {
  const s = await setup();
  const r = await addItem(s.admin, jevFor(), fact('payment_account', 'BANK-123-456-789'));
  expect(r).toEqual({ id: '', status: 'withheld' });
  expect(await s.admin.dal.find('memory_items')).toHaveLength(0);
  expect(await s.admin.dal.find('inbox_items')).toHaveLength(0);
  expect(await getFact(s.admin, 'supplier-a', 'payment_account')).toBeUndefined();
  const log = await everything(s);
  expect(log).not.toContain('BANK-123');
  expect(log).not.toContain('payment_account'); // not even the field name
  const entry = (await listAudit(s.admin.dal) as { action: string; after: { by: string } }[]).find((e) => e.action === 'memory.withheld')!;
  expect(entry.after.by).toBe('bank');

  const drug = await addItem(s.admin, jevFor(), { type: 'observation' as const, value: 'DRUGS-supply', sourceReference: 'source_document:test#line 2' });
  expect(drug.status).toBe('withheld');
  expect(await s.admin.dal.find('memory_items')).toHaveLength(0);

  const ok = await addItem(s.admin, jevFor(), fact('colour', 'red')); // ordinary information still goes through
  expect(ok.status).toBe('proposed');
});

test('the organisation can add its own rule; only an admin can; the rule reaches Jev as an option', async () => {
  const s = await setup();
  await expect(addRule(s.emp, 'no salaries')).rejects.toThrow(/admin/i);
  await expect(addRule(s.admin, '  ')).rejects.toThrow('Write the rule first.');
  await addRule(s.admin, 'anything about the owner family');
  asked.length = 0;
  const r = await addItem(s.admin, jevFor(), fact('note', 'SECRET-plan'));
  expect(r.status).toBe('withheld');
  expect(asked.at(-1)).toContain('custom_0');
  expect(await s.admin.dal.find('memory_items')).toHaveLength(0);
});

test('harmful categories cannot be switched off; a confidential one can, and is then not offered to Jev', async () => {
  const s = await setup();
  await expect(setCategories(s.admin, ['drugs'])).rejects.toThrow('cannot be switched off');
  await expect(setCategories(s.emp, ['phone'])).rejects.toThrow(/admin/i);
  asked.length = 0;
  await addItem(s.admin, jevFor(), fact('a', 1));
  expect(asked.at(-1)).toEqual(expect.arrayContaining(['allowed', 'drugs', 'sexual', ...Object.keys(SWITCHABLE)]));
  await setCategories(s.admin, ['phone']);
  await addItem(s.admin, jevFor(), fact('b', 2));
  expect(asked.at(-1)).not.toContain('phone');
  expect(asked.at(-1)).toContain('bank');
});

test('when Jev cannot tell, a person decides: the item waits for approval and is never accepted automatically', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.admin, 'Notes');
  await asOwner(s.db);
  await s.db.exec('ALTER TABLE workflows DISABLE TRIGGER workflows_mode'); // as the memory tests do: no approval path to exception-only mode yet
  await s.db.exec(`UPDATE workflows SET approval_mode = 'exception_only' WHERE id = '${wf}'`);
  await asApp(s.db);
  for (const jev of [down, jevFor(0.5)]) {
    const r = await addItem(s.admin, jev, fact(`f${asked.length}${Math.random()}`, 1), { workflowId: wf });
    expect(r.status).toBe('proposed'); // a sure "allowed" in exception-only mode would have been accepted at once
    const [card] = await s.admin.dal.find<{ id: string; detail: { tier_note: string } }>('inbox_items', { id: r.inboxId });
    expect(card.detail.tier_note).toContain('Privacy check');
  }
});

test('adding a rule looks again at what memory already holds: matches go out of use at once and their cards close', async () => {
  const s = await setup();
  const jev = jevFor();
  const secret = await addItem(s.admin, jev, fact('plan', 'SECRET-launch'));
  await approveItem(s.admin, secret.inboxId!);
  const waiting = await addItem(s.admin, jev, fact('plan2', 'SECRET-other'));
  const fine = await addItem(s.admin, jev, fact('colour', 'red'));
  await approveItem(s.admin, fine.inboxId!);
  expect(await getFact(s.admin, 'supplier-a', 'plan')).toBeDefined();

  await addRule(s.admin, 'the launch plan');
  expect(await rescan(s.admin, jev)).toBe(2);
  expect(await getFact(s.admin, 'supplier-a', 'plan')).toBeUndefined();
  expect((await listCurrent(s.admin)).map((i) => i.field)).toEqual(['colour']);
  expect((await listItems(s.admin)).map((i) => i.field).sort()).toEqual(['colour']);
  expect((await listItems(s.admin, { status: 'retired' }))).toHaveLength(0); // not even in the archive
  const [card] = await s.admin.dal.find<{ status: string; resolution: string }>('inbox_items', { id: waiting.inboxId });
  expect(card).toMatchObject({ status: 'resolved', resolution: 'withheld' });
  // Known limit: what was added before the rule existed is already in the append-only log and in closed cards. Only an erasure path can remove that.

  await removeRule(s.admin, (await s.admin.dal.find<{ id: string }>('privacy_rules'))[0].id); // switched off, not deleted
  expect(await s.admin.dal.find('privacy_rules')).toHaveLength(1);
});

test('a fix whose new value is covered is not applied and not stored', async () => {
  const s = await setup();
  const jev = jevFor();
  const r = await addItem(s.admin, jev, fact('contact', 'office'));
  await approveItem(s.admin, r.inboxId!);
  const fix = await correct(s.admin, jev, r.id, { value: 'BANK-999', reason: 'wrong_value' });
  expect(fix.status).toBe('withheld');
  expect(await s.admin.dal.find('correction_events')).toHaveLength(0);
  expect((await getFact(s.admin, 'supplier-a', 'contact'))?.value).toBe('office'); // the old value stays
  expect(await everything(s)).not.toContain('BANK-999');
});

test('a document: a covered one is not added to memory; a company-memory upload waits for approval; the original is kept either way', async () => {
  const s = await setup();
  const jev = jevFor();
  const bad = await uploadDocument(s.admin, s.st, jev, { filename: 'BANK-statement.txt', bytes: Buffer.from('BANK-1 and more') }, { approval: true });
  expect(bad.id).toBe('');
  expect(await s.admin.dal.find('source_documents')).toHaveLength(1); // the original is stored
  expect(await listItems(s.admin, { type: 'document' })).toHaveLength(0);
  expect(await s.admin.dal.find('inbox_items')).toHaveLength(0);

  const doc = await uploadDocument(s.emp, s.st, jev, { filename: 'pasted.txt', bytes: fixture('pasted.txt') }, { approval: true });
  const [item] = await s.admin.dal.find<{ status: string }>('memory_items', { id: doc.id });
  expect(item.status).toBe('proposed'); // not in use yet
  expect(await listCurrent(s.admin, { type: 'document' })).toHaveLength(0);
  const [card] = await s.admin.dal.find<{ id: string; kind: string }>('inbox_items');
  expect(card.kind).toBe('memory_approval');
  await approveItem(s.admin, card.id, 'general');
  expect(await listCurrent(s.admin, { type: 'document' })).toHaveLength(1);

  const plain = await uploadDocument(s.admin, s.st, jev, { filename: 'other.txt', bytes: Buffer.from('hello there') }); // the chat upload is unchanged
  expect((await s.admin.dal.find<{ status: string }>('memory_items', { id: plain.id }))[0].status).toBe('current');
});
