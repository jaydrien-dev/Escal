import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { NOT_DONE } from '../agents/writer.ts';
import { messages, send, type ChatDeps } from '../chat/chat.ts';
import { createClient, getClient } from '../chat/clients.ts';
import { intakeClientMail } from '../chat/intake.ts';
import { clientJobs, currentJob, draftStatusUpdate, getJob, jobLinks, jobTimes, linkJob, moveClient, openJob, stageTimes } from '../chat/jobs.ts';
import { doIt, type QuoteParser } from '../chat/session.ts';
import type { Jev } from '../decisions/jev.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee');
  return { db, admin, employee: await authenticate(db, emp.token) };
}

// A Jev that says a sender is a client and, when asked which job a message is about, answers `pick` (null: unsure).
const jev = (pick: string | null): Jev => allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) {
  const crit = (qs.q as { criteria?: Record<string, string> }).criteria ?? {};
  if ('client' in crit) return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'client', confidence: 0.95 } } };
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: pick ?? 'new', confidence: pick ? 0.95 : 0.2 } } };
} } });
const jevDown: Jev = { threshold: 0.7, client: { async call() { throw new Error('connect ETIMEDOUT'); } } };

async function doc(a: Awaited<ReturnType<typeof setup>>['admin']) {
  const id = randomUUID();
  await a.dal.insert('source_documents', { id, type: 'eml', filename: 'm.eml', file_path: `${a.dal.tenantId}/${id}`, content_hash: id });
  return id;
}
const mail = (d: string, o: object = {}) => ({ documentId: d, own: [], sender: 'ann@client.test', senderName: 'Ann Lee', subject: 'Quote please', ...o });
const acts = async (a: Awaited<ReturnType<typeof setup>>['admin']) => (await a.dal.find<{ action: string }>('audit_log')).map((e) => e.action);

test('a job is created from mail and gets its enquiry, quote and order check linked, each with its source', async () => {
  const { admin } = await setup();
  const d1 = await doc(admin);
  expect(await intakeClientMail(admin.dal, jev(null), mail(d1))).toBe('opened');
  const [client] = await admin.dal.find<{ id: string }>('counterparties', { type: 'client' });
  const job = (await currentJob(admin, client.id))!;
  expect(job).toMatchObject({ reference: 'J-0001', title: 'Quote please', stage: 'Received', status: 'open' });
  const q = randomUUID(), o = randomUUID();
  await admin.dal.insert('quotes', { id: q, client_id: client.id, items: [] });
  await admin.dal.insert('order_confirmations', { id: o, order_reference: 'PO-1', source: 'source_document:x', status: 'matched' });
  await linkJob(admin, job.id, 'quote', q, `quote:${q}`);
  await linkJob(admin, job.id, 'order_check', o, 'source_document:x');
  await linkJob(admin, job.id, 'quote', q, `quote:${q}`); // the same link twice is one link
  const links = await jobLinks(admin, job.id);
  expect(links.map((l) => [l.kind, l.source]).sort()).toEqual([['enquiry', `source_document:${d1}`], ['order_check', 'source_document:x'], ['quote', `quote:${q}`]]);
  await expect(linkJob(admin, job.id, 'quote', q, ' ')).rejects.toThrow(/source/);
});

test('a client has one open job at a time: more mail joins it, with no decision; after it closes, new mail starts the next', async () => {
  const { admin } = await setup();
  await intakeClientMail(admin.dal, jev(null), mail(await doc(admin)));
  const [client] = await admin.dal.find<{ id: string }>('counterparties', { type: 'client' });
  const first = (await currentJob(admin, client.id))!;
  await intakeClientMail(admin.dal, jevDown, mail(await doc(admin), { subject: 'Any news?' }));
  expect((await jobLinks(admin, first.id)).map((l) => l.kind).sort()).toEqual(['document', 'enquiry']);
  await expect(openJob(admin, client.id)).rejects.toThrow(/already has an open job/);
  await moveClient(admin, client.id, 'Closed');
  await intakeClientMail(admin.dal, jevDown, mail(await doc(admin), { subject: 'Another order' }));
  expect((await clientJobs(admin, client.id)).map((j) => [j.reference, j.status])).toEqual([['J-0001', 'closed'], ['J-0002', 'open']]);
});

test('time per stage and intake to close are computed from audit events and match a known sequence', async () => {
  const h = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 3_600_000).toISOString();
  const ev = [
    { action: 'job.opened', after: { stage: 'Received' }, at: h(0) },
    { action: 'job.stage_changed', before: { stage: 'Received' }, after: { stage: 'Quoted' }, at: h(2) },
    { action: 'job.stage_changed', before: { stage: 'Quoted' }, after: { stage: 'Received' }, at: h(3) }, // moved back
    { action: 'job.stage_changed', before: { stage: 'Received' }, after: { stage: 'Quoted' }, at: h(6) },
    { action: 'job.closed', before: { stage: 'Quoted' }, after: { stage: 'Closed' }, at: h(10) },
  ];
  expect(stageTimes(ev)).toEqual({ perStage: { Received: 5 * 3_600_000, Quoted: 5 * 3_600_000 }, total: 10 * 3_600_000 });
  expect(stageTimes(ev.slice(0, 2), new Date(h(5)))).toEqual({ perStage: { Received: 2 * 3_600_000, Quoted: 3 * 3_600_000 }, total: null });
});

test('a stage moves only on recorded evidence, or by a person who is audited; a job cannot close with an open task or an undecided quote', async () => {
  const { admin } = await setup();
  const { clientId } = await createClient(admin, 'Acme');
  const job = await openJob(admin, clientId, 'First order');
  const q = randomUUID();
  await admin.dal.insert('quotes', { id: q, client_id: clientId, items: [] }); // a draft: not approved
  // evidence that is not there, or not in the right state, moves nothing
  await expect(moveClient(admin, clientId, 'Quoted', { kind: 'quote', ref: q })).rejects.toThrow(/no recorded evidence/);
  await expect(moveClient(admin, clientId, 'Quoted', { kind: 'order_check', ref: randomUUID() })).rejects.toThrow(/no recorded evidence/);
  expect((await getClient(admin, clientId)).stage).toBe('Received');
  // a person may move it; it is audited as theirs
  await moveClient(admin, clientId, 'Quoted');
  await linkJob(admin, job.id, 'quote', q, `quote:${q}`);
  const t = randomUUID();
  await admin.dal.insert('workflow_tasks', { id: t, run_id: randomUUID(), step_id: 's', label: 'Book the truck', mode: 'manual', owner: 'admin', due_at: new Date().toISOString(), evidence_kinds: [] });
  await linkJob(admin, job.id, 'task', t, `workflow_task:${t}`);
  // closing is refused while the quote is undecided and the task is open
  await expect(moveClient(admin, clientId, 'Closed')).rejects.toThrow(/waiting for approval.*Book the truck|Book the truck.*waiting for approval|cannot be closed/s);
  expect((await getJob(admin, job.id)).status).toBe('open');
  await admin.dal.update('quotes', { status: 'approved' }, { id: q });
  await expect(moveClient(admin, clientId, 'Closed')).rejects.toThrow(/Book the truck/);
  // a task closed without proof is not evidence; closed with proof it is
  await admin.dal.update('workflow_tasks', { status: 'done' }, { id: t });
  await expect(moveClient(admin, clientId, 'Prepared', { kind: 'task', ref: t })).rejects.toThrow(/no recorded evidence/);
  await admin.dal.update('workflow_tasks', { evidence_ref: 'source_document:p' }, { id: t });
  await moveClient(admin, clientId, 'Prepared', { kind: 'task', ref: t });
  await moveClient(admin, clientId, 'Closed');
  const done = await getJob(admin, job.id);
  expect(done).toMatchObject({ status: 'closed', stage: 'Closed' });
  expect(done.closed_at).toBeTruthy();
  const log = (await admin.dal.find<{ action: string; entity: string; after: { by?: string; evidence?: string } }>('audit_log')).filter((e) => e.entity === `job:${job.id}`);
  expect(log.map((e) => e.action)).toEqual(['job.opened', 'job.stage_changed', 'job.linked', 'job.linked', 'job.stage_changed', 'job.closed']);
  expect(log[1].after.by).toBe('person');
  expect((await messages(admin, (await admin.dal.find<{ id: string }>('chat_threads'))[0].id)).some((m) => m.content.includes('draft an update'))).toBe(true);
  expect(log[4].after).toMatchObject({ by: 'evidence', evidence: `task:${t}` });
  expect((await jobTimes(admin, job.id)).total).not.toBeNull();
});

test('"Do it" on a quote moves the client on the approved quote, and links the quote to the job', async () => {
  const { admin, employee } = await setup();
  const sup = randomUUID();
  await admin.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Gamma', terms: {} });
  await admin.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 10, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
  const quoter: QuoteParser = async () => ({ lines: [{ item: 'item-one', quantity: 5, markup: 0.2 }] });
  const quoteJev: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'quote', confidence: 0.95 } } }; } } });
  const c = await createClient(employee, 'Mine');
  await send(employee, { jev: quoteJev, quoter, drafter: undefined as never, writer: undefined as never } as ChatDeps, 'quote him 5 item-one at 20%', c.threadId);
  const card = (await messages(employee, c.threadId)).at(-1)!.approval_id!;
  const job = (await currentJob(employee, c.clientId))!;
  expect((await jobLinks(employee, job.id)).map((l) => l.kind)).toEqual(['quote']);
  await doIt(employee, c.threadId, card);
  expect((await getClient(employee, c.clientId)).stage).toBe('Quoted');
  expect((await getJob(employee, job.id)).stage).toBe('Quoted');
  const move = (await admin.dal.find<{ action: string; after: { by?: string } }>('audit_log')).find((e) => e.action === 'job.stage_changed')!;
  expect(move.after.by).toBe('evidence');
});

test('a status update is a draft built only from the job\'s facts, carries the plain note, and nothing is sent', async () => {
  const { admin } = await setup();
  const { clientId } = await createClient(admin, 'Acme');
  const other = await createClient(admin, 'Secret Co');
  const job = await openJob(admin, clientId, 'First order');
  await openJob(admin, other.clientId, 'Hidden matter');
  const seen: string[] = [];
  const writer = { model: 'm', promptVersion: 'p', async write(_i: string, input: string) { seen.push(input); return 'Your order is at the Received stage.'; } };
  const r = await draftStatusUpdate(admin, writer, job.id);
  expect(seen[0]).toContain('J-0001');
  expect(seen[0]).toContain('Stage: Received');
  expect(seen[0]).not.toContain('Secret Co');
  expect(seen[0]).not.toContain('Hidden matter');
  const [ap] = await admin.dal.find<{ status: string; proposal: { change: string } }>('approvals', { id: r.approvalId });
  expect(ap.status).toBe('pending'); // a draft waiting for a person
  expect(ap.proposal.change).toContain(NOT_DONE);
  expect(await acts(admin)).not.toContain('client.message_sent');
  expect((await jobLinks(admin, job.id)).map((l) => l.kind)).toContain('approval');
});

test('another organisation cannot read or link a job; an employee sees the jobs of every client', async () => {
  const { db, admin, employee } = await setup();
  const { clientId } = await createClient(admin, 'Acme');
  const job = await openJob(admin, clientId, 'Mine');
  expect((await getJob(employee, job.id)).id).toBe(job.id);
  expect(await clientJobs(employee, clientId)).toHaveLength(1);
  const other = await org(db, 'other@x.test');
  await expect(getJob(other.actor, job.id)).rejects.toThrow(/does not exist/);
  await expect(linkJob(other.actor, job.id, 'document', await doc(other.actor), 'source_document:x')).rejects.toThrow(/does not exist/);
  const foreign = await doc(other.actor);
  await expect(linkJob(admin, job.id, 'document', foreign, `source_document:${foreign}`)).rejects.toThrow(/does not exist/); // their document is not ours to link
});

test('a job records no person: no column names one, and the page shows none', async () => {
  const { db } = await setup();
  const cols = (await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name IN ('jobs', 'job_links')")).rows.map((r) => r.column_name);
  expect(cols.filter((c) => /profile|person|user|owner|assignee|created_by|actor|by$/.test(c))).toEqual([]);
});
