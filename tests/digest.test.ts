import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { approve, createWorkflow } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { Jev } from '../decisions/jev.ts';
import { ingest } from '../ingestion/ingest.ts';
import { addItem } from '../memory/memory.ts';
import { createDraft, requestWorkflowActivation, sandboxRun, setDryRun, startRun } from '../workflows/engine.ts';
import { digestFor, openLink, sendDigests, smtpSender, useLink, type Mail, type Sender } from '../web/digest.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

const BASE = 'https://app.example.test';
const tier = (t: string): Jev => allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: { type: 'choice', choice: t, confidence: 0.95 } } }) } });
const recorder = () => { const sent: Mail[] = []; const sender: Sender = { async send(m) { sent.push(m); } }; return { sent, sender }; };

async function setup() {
  const db = await appDb();
  const { actor: admin, tenantId } = await org(db);
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  const emp = await authenticate(db, e.token);
  const fact = (field: string, value: unknown) => ({ type: 'fact' as const, entityKey: 'supplier-a', field, value, sourceReference: 'source_document:t#1' });
  // things waiting for the employee: two routine facts and one money fact (all from the admin), and a task for employees
  await addItem(admin, tier('general'), fact('colour', 'red'));
  await addItem(admin, tier('general'), fact('size', 'large'));
  await addItem(admin, tier('money'), fact('price', 'SECRETVALUE-4.20'));
  await admin.dal.insert('workflow_tasks', { id: randomUUID(), run_id: randomUUID(), step_id: 's1', label: 'Send the reply', mode: 'assisted', owner: 'employee', due_at: new Date(Date.now() + 3_600_000).toISOString(), evidence_kinds: ['reply_email'] });
  return { db, admin, emp, tenantId };
}
const tokenOf = (url: string) => url.split('/t/')[1];

test('a digest holds only titles of what waits for that person: routine things get a one-tap link, money and the rest open the app', async () => {
  const s = await setup();
  const lines = await digestFor(s.emp, BASE);
  const byText = (re: RegExp) => lines.find((l) => re.test(l.text))!;
  expect(byText(/Finish: Send the reply/)).toMatchObject({ url: `${BASE}/inbox`, tap: false });
  expect(byText(/2 routine items to approve/)).toMatchObject({ tap: true });
  expect(byText(/2 routine items to approve/).url).toMatch(/^https:\/\/app\.example\.test\/t\/[0-9a-f-]{36}\.[0-9a-f]{48}$/);
  expect(byText(/price of supplier-a/)).toMatchObject({ url: `${BASE}/inbox`, tap: false }); // money: sign in, no one-tap link
  expect(JSON.stringify(lines)).not.toContain('SECRETVALUE'); // titles only, never a value
  // an admin's items open the app (sign-in and two-step), whatever they are
  const admin = await digestFor(s.admin, BASE);
  expect(admin.every((l) => !l.tap || /Is this the work/.test(l.text) === false)).toBe(true);
  expect(admin.filter((l) => l.url.includes('/t/'))).toEqual([]);
});

test('the email goes once a day, only to active people of that organisation, only when something waits, and not at all without a mail server', async () => {
  const s = await setup();
  const r = recorder();
  expect(await sendDigests(s.db, s.tenantId, r.sender, BASE)).toBe(2); // the admin sees the open task; the employee has more
  expect(r.sent.map((m) => m.to).sort()).toEqual(['a@x.test', 'e@x.test']);
  const mine = r.sent.find((m) => m.to === 'e@x.test')!;
  expect(mine.subject).toBe('3 things waiting for you');
  expect(r.sent.every((m) => !m.text.includes('SECRETVALUE'))).toBe(true);
  expect(mine.text).toContain('One tap: https://app.example.test/t/');
  expect(r.sent.find((m) => m.to === 'a@x.test')!.text).not.toContain('/t/'); // an admin's open the app
  expect(await sendDigests(s.db, s.tenantId, r.sender, BASE)).toBe(0); // not twice in a day
  expect(await sendDigests(s.db, s.tenantId, r.sender, BASE, new Date(Date.now() + 86_400_000))).toBe(2); // but again tomorrow
  const entry = (await listAudit(s.admin.dal) as { action: string; after: { items: number } }[]).find((e) => e.action === 'digest.sent')!;
  expect(typeof entry.after.items).toBe('number'); // the count, not the words
  // nothing waiting means no email; another organisation's people are never reached
  const other = await org(s.db, 'b@y.test');
  expect(await sendDigests(s.db, other.tenantId, r.sender, BASE)).toBe(0);
  expect(r.sent.every((m) => ['e@x.test', 'a@x.test'].includes(m.to))).toBe(true);
  // no mail server set: no sender at all; set: a sender; offline mode: refused before anything is sent
  expect(smtpSender({})).toBeNull();
  expect(smtpSender({ SMTP_HOST: 'mail.example.test' })).toBeNull();
  const real = smtpSender({ SMTP_HOST: 'mail.example.test', SMTP_FROM: 'noreply@example.test', NET_MODE: 'offline' })!;
  await expect(real.send({ to: 'e@x.test', subject: 'x', text: 'x' })).rejects.toThrow('Offline mode is on');
});

test('a one-tap link only shows what it does when opened; its button does it once, as that person; wrong, altered, used, expired and other-organisation links are refused', async () => {
  const s = await setup();
  const url = (await digestFor(s.emp, BASE)).find((l) => l.tap)!.url;
  const token = tokenOf(url);
  const status = async () => (await s.admin.dal.find<{ field: string; status: string }>('memory_items')).map((i) => `${i.field}:${i.status}`).sort();
  expect(await status()).toEqual(['colour:proposed', 'price:proposed', 'size:proposed']);

  const seen = await openLink(s.db, token);
  expect(seen.what).toBe('Approve the routine items waiting for you');
  expect(await status()).toEqual(['colour:proposed', 'price:proposed', 'size:proposed']); // opening changed nothing
  await openLink(s.db, token); // as often as a mail scanner likes

  const flip = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
  for (const bad of [flip, 'nonsense', `${token.split('.')[0]}.`, `${randomUUID()}.${token.split('.')[1]}`]) await expect(openLink(s.db, bad)).rejects.toThrow('not valid');
  await expect(openLink(s.db, token, new Date(Date.now() + 49 * 3_600_000))).rejects.toThrow('expired'); // 48 hours

  expect(await useLink(s.db, token)).toBe('Approve the routine items waiting for you');
  expect(await status()).toEqual(['colour:current', 'price:proposed', 'size:current']); // the routine two; the money one waits for a look
  await expect(useLink(s.db, token)).rejects.toThrow('used'); // once
  await expect(openLink(s.db, token)).rejects.toThrow('not valid');
  const used = (await listAudit(s.admin.dal) as { action: string; actor: string }[]).filter((e) => e.action === 'digest.link_used');
  expect(used).toHaveLength(1);

  // another organisation cannot use it, and a link for an admin is never accepted
  const other = await org(s.db, 'b@y.test');
  const adminLink = randomUUID(), secret = 'a'.repeat(48);
  await s.admin.dal.insert('digest_links', { id: adminLink, token_hash: (await import('../accounts/crypto.ts')).sha256(secret), profile_id: s.admin.profileId, action: 'approve_routine', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
  await expect(openLink(s.db, `${s.tenantId}.${secret}`)).rejects.toThrow('not valid');
  await expect(openLink(s.db, `${other.tenantId}.${secret}`)).rejects.toThrow('not valid');
});

test('when the platform is unsure whether a message is the work, the digest carries a one-tap yes', async () => {
  const s = await setup();
  const st = storage();
  const wf = await createWorkflow(s.admin, 'W');
  const d = { name: 'Answer requests', summary: 'Read a request and send a reply.', trigger: { type: 'new_email', label: 'A request arrives' }, steps: [
    { id: 's1', type: 'extract', label: 'Read the request' }, { id: 's2', type: 'draft', label: 'Send the reply', execution: 'assisted', evidence: ['reply_email'] }, { id: 's3', type: 'compute', label: 'Work out the totals' }] };
  const r = await createDraft(s.admin.dal, wf, d, 'agent:builder');
  await sandboxRun(s.admin.dal, r.versionId!);
  await approve(s.admin, await requestWorkflowActivation(s.admin, r.versionId!));
  await setDryRun(s.admin, wf, false);
  const run = await startRun(s.admin.dal, wf, { type: 'new_email', thread_key: '<t@m.test>' } as { type: string }, { extract: async () => ({ output: 'read' }), compute: async () => ({}) });
  const doc = await ingest(s.admin, st, { filename: 'maybe.txt', bytes: Buffer.from('Maybe the quote was sent.') });
  const [task] = await s.admin.dal.find<{ id: string }>('workflow_tasks', { run_id: run.runId });
  await s.admin.dal.update('workflow_tasks', { candidate_ref: `source_document:${doc.id}` }, { id: task.id });
  const line = (await digestFor(s.emp, BASE)).find((l) => /Is this the work for "Send the reply"\?/.test(l.text))!;
  expect(line.tap).toBe(true);
  await useLink(s.db, tokenOf(line.url));
  expect((await s.admin.dal.find<{ status: string; evidence_ref: string }>('workflow_tasks', { id: task.id }))[0]).toMatchObject({ status: 'done', evidence_ref: `source_document:${doc.id}` });
});
