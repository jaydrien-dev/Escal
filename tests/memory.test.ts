import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { createWorkflow } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { Jev } from '../decisions/jev.ts';
import {
  addItem, approveItem, archiveDocument, correct, setMemoryApprovalAccess, getFact, isExpired, listCurrent, listDocuments, listItems, markOutputSent, proposeTidyUp, recordUsage,
  resolveAffected, resolveConflict, restoreItem, reverseAutoAcceptance, setTidyAfterDays, tidyAll, tidyDecide, uploadDocument, verifyDocument, type Item,
} from '../memory/memory.ts';
import { fixture, storage } from './fixtures.ts';
import { allowPrivacy, addMember, appDb, asApp, asOwner, org } from './helpers.ts';

// Stands in for Jev: the field name decides the tier.
const TIER: Record<string, string> = { price: 'money', payment_terms: 'commitments', contact: 'identity' };
const jevRaw: Jev = {
  threshold: 0.7,
  client: {
    async call(state) {
      const field = (state as { field?: string }).field ?? '';
      const choice = TIER[field] ?? 'general';
      return { model: 'jev-test-1', answers: { q: { type: 'choice', choice, confidence: 0.95, probabilities: { [choice]: 0.95 } } } };
    },
  },
};
const jev = allowPrivacy(jevRaw);
const down: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('connect ETIMEDOUT'); } } };

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const emp = await authenticate(db, e.token);
  return { db, admin, emp, st: storage() };
}
type S = Awaited<ReturnType<typeof setup>>;

const fact = (field: string, value: unknown, over: object = {}) => ({
  type: 'fact' as const, entityKey: 'supplier-a/item-1', field, value, currency: 'USD', sourceReference: 'source_document:test#line 1', ...over,
});
const inbox = (s: S, kind: string) => s.admin.dal.find<{ id: string; kind: string; status: string; suggested_action: string | null; detail: Record<string, unknown> }>('inbox_items', { kind });
// Adds a fact and has the admin approve it.
async function accepted(s: S, field: string, value: unknown, over: object = {}) {
  const r = await addItem(s.admin, jev, fact(field, value, over));
  await approveItem(s.admin, r.inboxId!);
  return r.id;
}

test('supersession does not overwrite history', async () => {
  const s = await setup();
  const first = await accepted(s, 'price', 10);
  const r = await addItem(s.admin, jev, fact('price', 12)); // same person, same key: proposes to replace
  expect(r.status).toBe('proposed');
  expect((await getFact(s.admin, 'supplier-a/item-1', 'price'))!.value).toBe(10); // still the old one until approved
  await approveItem(s.admin, r.inboxId!);
  const all = await s.admin.dal.find<Item>('memory_items', { entity_key: 'supplier-a/item-1', field: 'price' });
  expect(all).toHaveLength(2);
  const old = all.find((i) => i.id === first)!;
  expect(old).toMatchObject({ status: 'superseded', value: 10 });
  expect(all.find((i) => i.id === r.id)).toMatchObject({ status: 'current', value: 12, supersedes_id: first, trust_level: 'verified' });
  // The database refuses to rewrite a value.
  await expect(s.db.query('UPDATE memory_items SET value = $2 WHERE id = $1', [first, '99'])).rejects.toThrow();
});

test('conflicting items from different employees create an Inbox conflict item and none is used', async () => {
  const s = await setup();
  const first = await accepted(s, 'price', 10);
  const r = await addItem(s.emp, jev, fact('price', 12));
  expect(r.status).toBe('conflict');
  const [c] = await inbox(s, 'conflict');
  expect(c).toMatchObject({ status: 'open' });
  expect(await getFact(s.admin, 'supplier-a/item-1', 'price')).toBeUndefined(); // nothing picked silently
  await resolveConflict(s.admin, c.id, first);
  expect((await getFact(s.admin, 'supplier-a/item-1', 'price'))!.id).toBe(first);
  expect((await s.admin.dal.find<Item>('memory_items', { id: r.id }))[0].status).toBe('rejected');
});

test('a new item that starts before the current one is flagged as a conflict, even from the same person', async () => {
  const s = await setup();
  await accepted(s, 'price', 10, { validFrom: '2026-06-01' });
  const r = await addItem(s.admin, jev, fact('price', 9, { validFrom: '2026-01-01' }));
  expect(r.status).toBe('conflict');
  expect(await inbox(s, 'conflict')).toHaveLength(1);
});

test('a sent output is not changed when its fact is corrected; it is listed in the Inbox instead', async () => {
  const s = await setup();
  const itemId = await accepted(s, 'price', 10);
  const client = randomUUID(), quote = randomUUID();
  await s.admin.dal.insert('counterparties', { id: client, type: 'client', name: 'Client A' });
  await s.admin.dal.insert('quotes', { id: quote, client_id: client, items: [{ item: 'item-1', sell: 10 }], status: 'sent' });
  await recordUsage(s.admin, { type: 'quote', id: quote }, [itemId]);
  await markOutputSent(s.admin, { type: 'quote', id: quote });
  const before = await s.admin.dal.find('quotes', { id: quote });

  const fix = await correct(s.admin, jev, itemId, { value: 11, reason: 'wrong_value', note: 'typo' });
  expect((await getFact(s.admin, 'supplier-a/item-1', 'price'))!.value).toBe(11);
  expect(await s.admin.dal.find('quotes', { id: quote })).toEqual(before); // untouched
  const [aff] = await inbox(s, 'affected_by_correction');
  expect(aff).toMatchObject({ suggested_action: 'requote', status: 'open' });
  expect(aff.detail).toMatchObject({ output: { type: 'quote', id: quote, sent: true }, before: 10, after: 11 });
  const [ev] = await s.admin.dal.find<{ reason_code: string; old_value: unknown; new_value: unknown; affected_outputs: unknown[] }>('correction_events', { id: fix.eventId });
  expect(ev).toMatchObject({ reason_code: 'wrong_value', old_value: 10, new_value: 11 });
  expect(ev.affected_outputs).toHaveLength(1);
  await resolveAffected(s.admin, aff.id, 'no_action');
  expect((await inbox(s, 'affected_by_correction'))[0].status).toBe('resolved');
});

test('an employee correction waits for approval, and the old value stays in use until then', async () => {
  const s = await setup();
  const itemId = await accepted(s, 'price', 10);
  const fix = await correct(s.emp, jev, itemId, { value: 11, reason: 'outdated' });
  expect(fix.status).toBe('proposed');
  expect((await getFact(s.admin, 'supplier-a/item-1', 'price'))!.value).toBe(10);
  await approveItem(s.admin, fix.inboxId!);
  expect((await getFact(s.admin, 'supplier-a/item-1', 'price'))!.value).toBe(11);
});

test('an agent observation is not used as a fact before a person approves it', async () => {
  const s = await setup();
  const r = await addItem(s.admin, jev, fact('price', 10, { author: 'agent:ops' }));
  expect(r.status).toBe('proposed');
  expect(await getFact(s.admin, 'supplier-a/item-1', 'price')).toBeUndefined();
  await expect(recordUsage(s.admin, { type: 'quote', id: 'q1' }, [r.id])).rejects.toThrow(/proposed/);
  await approveItem(s.admin, r.inboxId!);
  const f = (await getFact(s.admin, 'supplier-a/item-1', 'price'))!;
  expect(f.trust_label).toBe('Verified');
  await recordUsage(s.admin, { type: 'quote', id: 'q1' }, [r.id]);
});

test('the memory_usage link is recorded with the trust label', async () => {
  const s = await setup();
  const verified = await accepted(s, 'price', 10);
  const general = await addItem(s.emp, jev, fact('note', 'prefers email', { entityKey: 'client-a' }));
  await approveItem(s.admin, general.inboxId!);
  const labels = await recordUsage(s.admin, { type: 'reply', id: 'r1' }, [verified, general.id]);
  expect(labels.map((l) => l.label)).toEqual(['Verified', 'Verified']);
  const rows = await s.admin.dal.find<{ item_id: string; output_type: string; output_id: string; trust_level: string }>('memory_usage');
  expect(rows.map((r) => [r.item_id, r.output_type, r.output_id, r.trust_level]).sort())
    .toEqual([[verified, 'reply', 'r1', 'verified'], [general.id, 'reply', 'r1', 'verified']].sort());
  expect((await listAudit(s.admin.dal)).some((e) => e.action === 'memory.used')).toBe(true);
});

test('employee-provided items that were accepted automatically carry the unverified label', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.admin, 'Notes');
  // No approval path to exception-only mode yet in this test: flip it as the table owner.
  await asOwner(s.db);
  await s.db.exec('ALTER TABLE workflows DISABLE TRIGGER workflows_mode');
  await s.db.exec(`UPDATE workflows SET approval_mode = 'exception_only' WHERE id = '${wf}'`);
  await asApp(s.db);

  const r = await addItem(s.emp, jev, fact('note', 'prefers email', { entityKey: 'client-a' }), { workflowId: wf });
  expect(r.status).toBe('current');
  const f = (await listItems(s.admin, { id: r.id }))[0];
  expect(f).toMatchObject({ auto_accepted: true, trust_level: 'employee_provided' });
  expect(f.trust_label).toMatch(/Unverified/);
  // Money is never automatic, even in exception-only mode.
  expect((await addItem(s.emp, jev, fact('price', 10), { workflowId: wf })).status).toBe('proposed');
  // The acceptance can be reversed.
  const r2 = await addItem(s.emp, jev, fact('note', 'prefers phone', { entityKey: 'client-a' }), { workflowId: wf });
  expect(r2.status).toBe('current'); // same person, same key: replaces the first
  await reverseAutoAcceptance(s.admin, r2.id);
  expect((await getFact(s.admin, 'client-a', 'note'))!.id).toBe(r.id);
});

test('general items are not accepted automatically in approval mode or without a workflow', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.admin, 'Notes');
  expect((await addItem(s.emp, jev, fact('note', 'a', { entityKey: 'client-a' }), { workflowId: wf })).status).toBe('proposed');
  expect((await addItem(s.emp, jev, fact('note', 'b', { entityKey: 'client-b' }))).status).toBe('proposed');
});

test('when Jev is down the tier stays empty, the item waits for a person, and the person must choose a tier', async () => {
  const s = await setup();
  const r = await addItem(s.admin, down, fact('price', 10));
  expect(r.status).toBe('proposed');
  expect((await s.admin.dal.find<Item>('memory_items', { id: r.id }))[0].risk_tier).toBeNull();
  await expect(approveItem(s.admin, r.inboxId!)).rejects.toThrow(/risk tier/);
  await approveItem(s.admin, r.inboxId!, 'money');
  expect((await getFact(s.admin, 'supplier-a/item-1', 'price'))!.risk_tier).toBe('money');
});

test('archiving a document retires the facts derived from it, keeps the original and every row, and logs it', async () => {
  const s = await setup();
  const up = await uploadDocument(s.emp, s.st, jev, { filename: 'pasted.txt', bytes: fixture('pasted.txt') });
  const path = (await s.admin.dal.find<{ file_path: string }>('source_documents', { id: up.documentId }))[0].file_path;
  const fid = (await addItem(s.emp, jev, fact('price', 10, { documentId: up.documentId, sourceReference: `source_document:${up.documentId}#line 1` })));
  await approveItem(s.admin, fid.inboxId!);
  // A fact from elsewhere that this one had replaced comes back.
  const older = await accepted(s, 'price', 8, { entityKey: 'supplier-b/item-2' });
  const repl = await addItem(s.emp, jev, fact('price', 9, { entityKey: 'supplier-b/item-2', documentId: up.documentId }));
  expect(repl.status).toBe('conflict'); // different people
  await resolveConflict(s.admin, repl.inboxId!, repl.id);
  expect((await s.admin.dal.find<Item>('memory_items', { id: older }))[0].status).toBe('superseded');

  expect(existsSync(join(s.st.root, path))).toBe(true);
  expect((await archiveDocument(s.emp, up.documentId)).archived).toBe(3);
  const kept = await s.admin.dal.find<Item>('memory_items', { document_id: up.documentId });
  expect(kept).toHaveLength(3); // nothing is deleted
  expect(kept.every((i) => i.status === 'retired')).toBe(true);
  expect(await s.admin.dal.find('source_documents', { id: up.documentId })).toHaveLength(1);
  expect(existsSync(join(s.st.root, path))).toBe(true); // the original stays
  expect(await getFact(s.admin, 'supplier-a/item-1', 'price')).toBeUndefined(); // but is no longer used
  expect((await s.admin.dal.find<Item>('memory_items', { id: older }))[0].status).toBe('current');
  const log = (await listAudit(s.admin.dal)).filter((e) => e.action === 'memory.retired');
  expect(log).toHaveLength(3);
  expect(log[0]).toMatchObject({ actor: s.emp.profileId });
  await expect(archiveDocument(s.emp, up.documentId)).rejects.toThrow(/already archived/);
  // The database has no way to delete any of it.
  await expect(s.db.query('DELETE FROM memory_items')).rejects.toThrow();
  await expect(s.db.query('DELETE FROM source_documents')).rejects.toThrow();
});

test('an admin can restore an archived item, unless a newer value took its place; an employee cannot', async () => {
  const s = await setup();
  const old = await accepted(s, 'price', 10);
  await expect(restoreItem(s.admin, old)).rejects.toThrow(/only an archived/);
  await tidyOne(s, old);
  expect(await getFact(s.admin, 'supplier-a/item-1', 'price')).toBeUndefined();
  await expect(restoreItem(s.emp, old)).rejects.toThrow();
  const newer = await accepted(s, 'price', 12); // the key is free, so a new value is added
  await expect(restoreItem(s.admin, old)).rejects.toThrow(/newer value/);
  expect((await getFact(s.admin, 'supplier-a/item-1', 'price'))!.id).toBe(newer);
  await tidyOne(s, newer);
  await restoreItem(s.admin, old);
  expect((await listItems(s.admin, { id: old }))[0]).toMatchObject({ status: 'current', retired_reason: null }); // back in the list (it still has its past end date, so it is not used)
  expect((await listAudit(s.admin.dal)).map((e) => e.action)).toContain('memory.restored');
});

// Archives one item through the tidy-up path an admin uses: expire it, find it, archive it.
async function tidyOne(s: S, id: string) {
  await asOwner(s.db);
  await s.db.query(`UPDATE memory_items SET valid_to = '2020-01-01' WHERE id = $1`, [id]);
  await asApp(s.db);
  await proposeTidyUp(s.admin);
  const card = (await inbox(s, 'tidy_up')).find((r) => r.status === 'open' && (r as unknown as { memory_item_id: string }).memory_item_id === id)!;
  await tidyDecide(s.admin, card.id, 'archive');
}

test('an expired fact is not used by anyone, but nothing changes until an admin archives it', async () => {
  const s = await setup();
  const id = await accepted(s, 'price', 10, { validTo: '2020-01-01' });
  expect(await getFact(s.admin, 'supplier-a/item-1', 'price')).toBeUndefined();
  expect((await listCurrent(s.admin, { type: 'fact' })).map((i) => i.id)).toEqual([]);
  expect((await listItems(s.admin, { id }))[0].status).toBe('current'); // not changed by a date passing
  await expect(recordUsage(s.admin, { type: 'quote', id: 'q1' }, [id])).rejects.toThrow(/expired/);
  expect(isExpired({ valid_to: '2020-01-01' })).toBe(true);
  expect(isExpired({ valid_to: new Date().toISOString().slice(0, 10) })).toBe(false); // still valid on its last day
  expect(isExpired({ valid_to: null })).toBe(false);
});

test('tidy-up: expired items and copies are put forward, a person archives or keeps them, nothing is proposed twice', async () => {
  const s = await setup();
  const gone = await accepted(s, 'price', 10, { validTo: '2020-01-01' }); // money tier: still only proposed, never acted on
  const live = await accepted(s, 'note', 'prefers email', { entityKey: 'client-a' });
  const first = await proposeTidyUp(s.admin);
  expect(first).toEqual({ proposed: 1, unusedCheck: false });
  expect((await proposeTidyUp(s.admin)).proposed).toBe(0); // already waiting
  const [card] = await inbox(s, 'tidy_up');
  expect(card.detail).toMatchObject({ reason: 'expired' });
  expect((await listItems(s.admin, { id: gone }))[0].status).toBe('current'); // proposed only
  await expect(proposeTidyUp(s.emp)).rejects.toThrow();
  await expect(tidyDecide(s.emp, card.id, 'archive')).rejects.toThrow();
  await tidyDecide(s.admin, card.id, 'archive');
  expect((await listItems(s.admin, { id: gone }))[0]).toMatchObject({ status: 'retired', retired_reason: 'expired' });
  expect((await listItems(s.admin, { id: live }))[0].status).toBe('current');
  await expect(tidyDecide(s.admin, card.id, 'archive')).rejects.toThrow(/already decided/);

  // A document that is a copy of an earlier one is put forward too; keeping it stops it coming back.
  const a1 = await uploadDocument(s.admin, s.st, jev, { filename: 'one.txt', bytes: Buffer.from('Hello team, the Alpha price list is attached below. Thanks.') });
  const a2 = await uploadDocument(s.admin, s.st, jev, { filename: 'fwd.txt', bytes: Buffer.from('> old text\nHELLO team, the alpha price list is attached below.   Thanks.\n') });
  expect(a2.documentId).not.toBe(a1.documentId);
  expect((await s.admin.dal.find<{ duplicate_of: string | null; processing: string }>('source_documents', { id: a2.documentId }))[0]).toMatchObject({ duplicate_of: a1.documentId, processing: 'duplicate' });
  expect((await proposeTidyUp(s.admin)).proposed).toBe(1);
  const copy = (await inbox(s, 'tidy_up')).find((r) => r.status === 'open')!;
  expect(copy.detail).toMatchObject({ reason: 'duplicate' });
  await tidyDecide(s.admin, copy.id, 'keep');
  expect((await listItems(s.admin, { id: a2.id }))[0].status).toBe('current');
  expect((await inbox(s, 'tidy_up')).filter((r) => r.status === 'open')).toHaveLength(0);
});

test('tidy-up: unused general notes are found only when the admin sets a number of days, and use protects them', async () => {
  const s = await setup();
  const stale = await accepted(s, 'note', 'old habit', { entityKey: 'client-a' });
  const used = await accepted(s, 'note', 'prefers email', { entityKey: 'client-b' });
  const money = await accepted(s, 'price', 10);
  await recordUsage(s.admin, { type: 'chat_reply', id: 'r1' }, [used]);
  await asOwner(s.db);
  await s.db.query(`UPDATE memory_items SET created_at = now() - interval '100 days'`);
  await s.db.query(`UPDATE memory_usage SET at = now() - interval '5 days'`);
  await asApp(s.db);

  expect(await proposeTidyUp(s.admin)).toEqual({ proposed: 0, unusedCheck: false }); // no number set: nothing guessed
  await expect(setTidyAfterDays(s.emp, 30)).rejects.toThrow();
  await expect(setTidyAfterDays(s.admin, 0)).rejects.toThrow(/whole number/);
  await setTidyAfterDays(s.admin, 30);
  expect(await proposeTidyUp(s.admin)).toEqual({ proposed: 1, unusedCheck: true });
  const [card] = await inbox(s, 'tidy_up');
  expect(card).toMatchObject({ status: 'open', detail: { reason: 'unused' } });
  expect((card as unknown as { memory_item_id: string }).memory_item_id).toBe(stale); // not the used note, never the money one
  expect((await listItems(s.admin, { id: money }))[0].status).toBe('current');
  await tidyDecide(s.admin, card.id, 'keep');
  expect((await proposeTidyUp(s.admin)).proposed).toBe(0); // kept: not asked again for the same time
  expect(await tidyAll(s.admin, 'archive')).toBe(0);
});

test('archive all: every open tidy-up card is archived in one go', async () => {
  const s = await setup();
  await accepted(s, 'price', 10, { validTo: '2020-01-01' });
  await accepted(s, 'note', 'x', { entityKey: 'client-a', validTo: '2020-01-01' });
  expect((await proposeTidyUp(s.admin)).proposed).toBe(2);
  expect(await tidyAll(s.admin, 'archive')).toBe(2);
  expect((await listItems(s.admin, { status: 'retired' }))).toHaveLength(2);
});

test('a restricted document, and the facts taken from it, are hidden from an unauthorised role', async () => {
  const s = await setup();
  const up = await uploadDocument(s.admin, s.st, jev, { filename: 'pasted.txt', bytes: fixture('pasted.txt'), restricted: true });
  const open = await uploadDocument(s.admin, s.st, jev, { filename: 'prices.xlsx', bytes: fixture('prices.xlsx') });
  const r = await addItem(s.admin, jev, fact('price', 10, { documentId: up.documentId }));
  await approveItem(s.admin, r.inboxId!);

  expect((await listDocuments(s.admin)).map((d) => d.id).sort()).toEqual([up.id, open.id].sort());
  expect((await listDocuments(s.emp)).map((d) => d.id)).toEqual([open.id]); // any employee sees the unrestricted one
  expect(await getFact(s.emp, 'supplier-a/item-1', 'price')).toBeUndefined();
  expect(await getFact(s.admin, 'supplier-a/item-1', 'price')).toBeDefined();
  await expect(recordUsage(s.emp, { type: 'quote', id: 'q' }, [r.id])).rejects.toThrow();
  await expect(archiveDocument(s.emp, up.documentId)).rejects.toThrow();
  await expect(addItem(s.emp, jev, fact('price', 5, { documentId: up.documentId }))).rejects.toThrow(/no such document/);
  expect((await s.admin.dal.find('memory_items', { document_id: up.documentId })).length).toBe(2);
});

test('every memory item has a source reference, a training flag of unknown, and no consent yet', async () => {
  const s = await setup();
  await expect(addItem(s.admin, jev, fact('price', 1, { sourceReference: ' ' }))).rejects.toThrow(/source/);
  const id = await accepted(s, 'price', 10);
  expect((await s.admin.dal.find<Item & { training_eligible: string; consent_ref: string | null }>('memory_items', { id }))[0])
    .toMatchObject({ training_eligible: 'unknown', consent_ref: null });
});

test('the training tables exist but the app cannot reach them', async () => {
  const s = await setup();
  await expect(s.db.query('SELECT 1 FROM dataset_snapshots')).rejects.toThrow();
  await expect(s.db.query('SELECT 1 FROM model_registry')).rejects.toThrow();
});

test('another organisation cannot see memory, usage or inbox rows', async () => {
  const s = await setup();
  await accepted(s, 'price', 10);
  const other = await org(s.db, 'other@x.test');
  for (const t of ['memory_items', 'memory_usage', 'inbox_items']) expect(await other.actor.dal.find(t)).toHaveLength(0);
});

test('employees may decide memory items by default but not their own; an admin can make it admin-only', async () => {
  const s = await setup();
  const mine = await addItem(s.emp, jev, fact('price', 10));
  await expect(approveItem(s.emp, mine.inboxId!)).rejects.toThrow(/not allowed/); // not their own
  const theirs = await addItem(s.admin, jev, fact('payment_terms', '30 days', { entityKey: 'supplier-b' }));
  await approveItem(s.emp, theirs.inboxId!);
  expect((await getFact(s.admin, 'supplier-b', 'payment_terms'))!.trust_level).toBe('verified');

  await setMemoryApprovalAccess(s.admin, 'admin_only');
  const more = await addItem(s.admin, jev, fact('payment_terms', '60 days', { entityKey: 'supplier-c' }));
  await expect(approveItem(s.emp, more.inboxId!)).rejects.toThrow(/admin only/);
  await expect(setMemoryApprovalAccess(s.emp, 'any_employee')).rejects.toThrow();
  await approveItem(s.admin, more.inboxId!);
});

test('an employee cannot decide an item they are not allowed to see', async () => {
  const s = await setup();
  const up = await uploadDocument(s.admin, s.st, jev, { filename: 'pasted.txt', bytes: fixture('pasted.txt'), restricted: true });
  const r = await addItem(s.admin, jev, fact('price', 10, { documentId: up.documentId }));
  await expect(approveItem(s.emp, r.inboxId!)).rejects.toThrow(/not allowed/);
});

test('an admin verifies a document; general facts from it are verified with it, but money, commitments and identity still need approval', async () => {
  const s = await setup();
  const up = () => uploadDocument(s.emp, s.st, jev, { filename: 'terms.txt', bytes: Buffer.from(fixture('pasted.txt')) });
  const { id, documentId } = await up();
  const from = { documentId, sourceReference: `source_document:${documentId}` };

  expect((await addItem(s.emp, jev, fact('note', 'a', { entityKey: 'client-a', ...from }))).status).toBe('proposed'); // document not verified yet
  await expect(verifyDocument(s.emp, id)).rejects.toThrow('admin only');
  await verifyDocument(s.admin, id);
  expect((await listItems(s.admin, { id }))[0]).toMatchObject({ trust_level: 'verified', approved_by: s.admin.profileId });
  await expect(verifyDocument(s.admin, id)).rejects.toThrow('already verified');

  const general = await addItem(s.emp, jev, fact('note', 'prefers email', { entityKey: 'client-b', ...from }));
  expect(general.status).toBe('current');
  expect((await listItems(s.admin, { id: general.id }))[0]).toMatchObject({ trust_level: 'verified', auto_accepted: true, approved_by: s.admin.profileId });
  for (const field of ['price', 'payment_terms', 'contact']) {
    const r = await addItem(s.emp, jev, fact(field, 'x', { entityKey: 'client-c', ...from }));
    expect(r.status).toBe('proposed');
    expect(r.inboxId).toBeDefined();
  }
  expect((await listAudit(s.admin.dal)).map((e) => e.action)).toContain('memory.document_verified');
});
