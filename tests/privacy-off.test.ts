import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { filingView } from '../agents/filing.ts';
import { madeView } from '../agents/history.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { ingest } from '../ingestion/ingest.ts';
import { listCurrent, uploadDocument } from '../memory/memory.ts';
import { privacyOn, screen } from '../memory/privacy.ts';
import { searchAll } from '../web/search.ts';
import { storage } from './fixtures.ts';
import { addMember, appDb, org } from './helpers.ts';

// The privacy layer is OFF by default (founder, 15 Nov 2026: "we start from no guardrails first, then add privacy things as we go along"). This is the default, with nothing set: no content check
// on what memory takes in, nothing hidden because it was marked restricted, uploaded documents and prices visible to everyone in the business. (The tests that cover the layer itself run with
// PRIVACY_RULES=1.) What this switch does NOT touch: who may approve, sign-in, the audit log, one business never seeing another.
const asked: string[] = [];
const jev: Jev = { threshold: 0.7, client: { async call(_s, qs) { const q = qs.q as JevQuestion; const keys = Object.keys((q as { criteria: object }).criteria); asked.push(keys.join(',')); return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: keys.includes('allowed') ? 'allowed' : keys[0], confidence: 0.95 } } }; } } };

test('with nothing set the privacy layer is off: no content check is asked, a restricted document is visible to an employee, and documents and prices show for everyone', async () => {
  expect(process.env.PRIVACY_RULES).toBeUndefined(); expect(privacyOn()).toBe(false);
  const db = await appDb(), o = await org(db), admin = o.actor, st = storage();
  const e = await addMember(db, admin, 'e@x.test', 'employee'), employee = await authenticate(db, e.token);
  asked.length = 0;
  expect(await screen(admin, jev, { type: 'fact', entity_key: 'client-a', field: 'phone', value: '+60 12 345 6789' })).toEqual({ verdict: 'allowed' }); // a phone number, a thing the check kept out
  expect(asked.filter((k) => k.includes('allowed')), 'Jev was not asked the privacy question').toEqual([]);
  const up = await uploadDocument(admin, st, jev, { filename: 'salaries.csv', bytes: Buffer.from('name,salary\nAnn,5000\n'), restricted: true });
  expect((await listCurrent(employee, { type: 'document' })).map((i) => i.id), 'a document marked restricted is visible to an employee').toContain(up.id);
  await ingest(admin, st, { filename: 'statement.csv', bytes: Buffer.from('a,b\n1,2\n') });
  await admin.dal.insert('counterparties', { id: crypto.randomUUID(), type: 'supplier', name: 'Gamma', terms: {} });
  const seen = (await filingView(employee)).entries.map((x) => x.kind);
  expect(seen).toContain('document'); // uploaded documents are no longer admins only
  expect((await searchAll(employee, 'statement')).filed).toHaveLength(1);
  const run = crypto.randomUUID();
  await admin.dal.insert('portal_runs', { id: run, kind: 'computer', portal_id: null, goal: 'x', requested_by: 'agent:admin', task_id: null, thread_id: null, how: 'model' });
  const doc = await ingest(admin, st, { filename: 'made.csv', bytes: Buffer.from('x\n1\n') });
  await admin.dal.update('portal_runs', { status: 'done', document_ids: [doc.id], finished_at: new Date().toISOString() }, { id: run });
  expect((await madeView(employee)).files.map((f) => f.name)).toEqual(['made.csv']); // an employee sees what jobs made
});

test('switched on, the same things are hidden and checked again (so the layer can be brought back piece by piece)', async () => {
  process.env.PRIVACY_RULES = '1';
  try {
    expect(privacyOn()).toBe(true);
    const db = await appDb(), o = await org(db), admin = o.actor, st = storage();
    const e = await addMember(db, admin, 'e@x.test', 'employee'), employee = await authenticate(db, e.token);
    asked.length = 0;
    await screen(admin, jev, { type: 'fact', entity_key: 'client-a', field: 'phone', value: '+60 12 345 6789' });
    expect(asked.filter((k) => k.includes('allowed'))).toHaveLength(1); // now Jev is asked
    const up = await uploadDocument(admin, st, jev, { filename: 'salaries.csv', bytes: Buffer.from('name,salary\nAnn,5000\n'), restricted: true });
    expect((await listCurrent(employee, { type: 'document' })).map((i) => i.id)).not.toContain(up.id);
    expect((await madeView(employee)).files).toEqual([]);
  } finally { delete process.env.PRIVACY_RULES; }
});
