import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test, vi } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { createWorkflow } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { Jev } from '../decisions/jev.ts';
import type { ImapTransport } from '../integrations/imap.ts';
import { connectMailbox, pullMailbox, setFolders, setSentFolders, type MailDeps } from '../integrations/mailbox.ts';
import { logWithheld } from '../memory/privacy.ts';
import { totpNow } from '../accounts/crypto.ts';
import { listen } from '../web/server.ts';
import { operationsBody, operationsView } from '../web/operations.ts';
import { buildDigest, answerStep, stepReviews } from '../workflows/evidence.ts';
import type { Definition } from '../workflows/definition.ts';
import { approve } from '../approvals/approvals.ts';
import { createDraft, requestWorkflowActivation, sandboxRun, shadowRun, type Executors } from '../workflows/engine.ts';
import { draftFromEvidence } from '../workflows/design.ts';
import { answerByHand, answerShadow, scanShadow, setShadow, setShadowWait, shadowReport, workInbox } from '../workflows/shadow.ts';
import type { Drafter } from '../workflows/builder.ts';
import { ingest } from '../ingestion/ingest.ts';
import { fixtureAssist, storage } from './fixtures.ts';
import { addMember, appDb, org, PW, type Db } from './helpers.ts';
import { MAX_ASKS_PER_DAY } from '../config/asks.ts';

const ENV = { CREDENTIAL_KEY: randomBytes(32).toString('hex') };
const PASSWORD = 'pw-secret';
const BOX = 'me@mail.example.test';

// A fake mail server behind the transport, as in the mailbox tests, with a record of every command.
type Folders = Record<string, { validity: number; messages: { uid: number; raw: Buffer }[] }>;
function fakeServer(folders: Folders) {
  const commands: string[] = [];
  let current = '';
  const t: ImapTransport = {
    async send(cmd) {
      commands.push(cmd);
      const ok = (s = '') => ({ ok: true, raw: Buffer.from(`${s}A1 OK done\r\n`, 'latin1') });
      if (/^(LOGIN|AUTHENTICATE)/.test(cmd)) return ok();
      if (cmd.startsWith('LIST')) return ok(Object.keys(folders).map((f) => `* LIST (\\HasNoChildren) "/" "${f}"\r\n`).join(''));
      const ex = cmd.match(/^EXAMINE "(.*)"$/);
      if (ex) { current = ex[1]; return ok(`* OK [UIDVALIDITY ${folders[current].validity}] ok\r\n`); }
      const se = cmd.match(/^UID SEARCH UID (\d+):\*$/);
      if (se) { const all = folders[current].messages.map((m) => m.uid), hit = all.filter((u) => u >= Number(se[1])); return ok(`* SEARCH ${(hit.length ? hit : all.slice(-1)).join(' ')}\r\n`); }
      const fe = cmd.match(/^UID FETCH (\d+) \(BODY\.PEEK\[\]\)$/);
      if (fe) {
        const m = folders[current].messages.find((x) => x.uid === Number(fe[1]))!;
        return { ok: true, raw: Buffer.concat([Buffer.from(`* 1 FETCH (UID ${m.uid} BODY[] {${m.raw.length}}\r\n`), m.raw, Buffer.from(')\r\nA1 OK done\r\n')]) };
      }
      return { ok: false, raw: Buffer.from('A1 BAD unknown\r\n') };
    },
    close() {},
  };
  return { commands, connect: async () => t };
}

const eml = (o: { mid: string; from: string; date: string; refs?: string; body: string }) => Buffer.from(
  `Message-ID: <${o.mid}@m.test>\r\nFrom: ${o.from}\r\nTo: x@m.test\r\nSubject: Item\r\nDate: ${o.date}\r\n${o.refs ? `References: <${o.refs}@m.test>\r\nIn-Reply-To: <${o.refs}@m.test>\r\n` : ''}\r\n${o.body}\r\n`);

// Three requests come in; two are answered (one as the workflow would, one differently); one is not answered;
// and one message is sent that answers nothing that came in.
const MAIL: Folders = {
  INBOX: { validity: 1, messages: [
    { uid: 1, raw: eml({ mid: 'in1', from: 'Supplier A <a@supplier.test>', date: '1 Jan 2099 09:00:00 +0000', body: 'Please quote item one.' }) },
    { uid: 2, raw: eml({ mid: 'in2', from: 'b@supplier.test', date: '1 Jan 2099 10:00:00 +0000', body: 'Please quote item two.' }) },
    { uid: 3, raw: eml({ mid: 'in3', from: 'a@supplier.test', date: '1 Jan 2099 11:00:00 +0000', body: 'Please quote item three.' }) },
  ] },
  Sent: { validity: 1, messages: [
    { uid: 1, raw: eml({ mid: 'r1', from: BOX, date: '1 Jan 2099 12:00:00 +0000', refs: 'in1', body: 'The quote for item one is attached.' }) },
    { uid: 2, raw: eml({ mid: 'r2', from: BOX, date: '1 Jan 2099 15:00:00 +0000', refs: 'in2', body: 'ALTERNATIVE: I will phone them instead.' }) },
    { uid: 3, raw: eml({ mid: 'out4', from: BOX, date: '1 Jan 2099 16:00:00 +0000', body: 'A general note to a client.' }) },
    // a reply to mail from before shadow mode (never read here): not "done by hand"
    { uid: 4, raw: eml({ mid: 'r5', from: BOX, date: '1 Jan 2099 17:00:00 +0000', refs: 'ghost', body: 'Following up on an older request.' }) },
  ] },
};

const dfn = (): Definition => ({
  name: 'Answer requests', summary: 'When a request arrives, draft a reply and record it.', trigger: { type: 'new_email', label: 'A request arrives by email' },
  steps: [
    { id: 's1', type: 'extract', label: 'Read the request' }, { id: 's2', type: 'draft', label: 'Draft a reply' },
    { id: 's3', type: 'request_approval', label: 'Check the reply with you' }, { id: 's4', type: 'update_record', label: 'Record the request' },
    { id: 's5', type: 'notify', label: 'Tell the team' },
  ],
});

// Spies: the reading steps run; anything that would act must never be called.
function spies() {
  const n = { extract: 0, draft: 0, update_record: 0, notify: 0 };
  const ex: Executors = {
    extract: async () => { n.extract++; return { output: 'request read' }; }, draft: async () => { n.draft++; return { output: 'The quote is attached.' }; },
    update_record: async () => { n.update_record++; return {}; }, notify: async () => { n.notify++; return {}; },
  };
  return { n, ex };
}

const jevFor = (choose: (action: string) => string): Jev => ({ threshold: 0.7, client: { call: async (state) => ({ model: 'jev-test-1', answers: { q: { type: 'choice', choice: choose((state as { action: string }).action), confidence: 0.95 } } }) } });
const sameOrDifferent = jevFor((action) => (action.includes('ALTERNATIVE') ? 'different' : 'same'));
const jevDown: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('down'); } } };

const copyOf = (m: Folders): Folders => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { ...v, messages: [...v.messages] }]));

async function world(db: Db, o: { shadow?: boolean; email?: string; mail?: Folders; auto?: boolean; jev?: Jev } = {}) {
  const t = await org(db, o.email ?? 'a@x.test');
  const server = fakeServer(o.mail ?? MAIL), sp = spies(), fetch = vi.fn();
  const deps: MailDeps = {
    st: storage(), assist: fixtureAssist(t.actor), router: async () => ({ routed: true, label: 'enquiry', confidence: 0.9 }),
    connect: server.connect, net: { env: ENV, fetch: fetch as unknown as typeof globalThis.fetch }, firstPull: 100, executors: sp.ex, jev: o.jev,
  };
  const id = await connectMailbox(t.actor, { host: 'mail.example.test', username: BOX, password: PASSWORD }, ENV);
  if (!o.auto) { await setFolders(t.actor, id, ['INBOX', 'Sent']); await setSentFolders(t.actor, id, ['Sent']); }
  const wf = await createWorkflow(t.actor, 'Answer requests');
  const draft = await createDraft(t.actor.dal, wf, dfn(), 'agent:builder');
  if (o.shadow) await setShadow(t.actor, draft.versionId!, true);
  const pull = () => pullMailbox(t.actor.dal, id, deps);
  return { ...t, server, deps, spies: sp, fetch, id, wf, versionId: draft.versionId!, pull };
}

const docOf = async (a: { dal: import('../tenancy/dal.ts').TenantDal }, mid: string) =>
  (await a.dal.find<{ document_id: string }>('mail_messages', { message_id: `<${mid}@m.test>` }))[0].document_id;

test('the digest counts what recurs, cites its sources, and leaves out whatever the privacy rules keep out', async () => {
  const db = await appDb();
  const w = await world(db);
  expect((await w.pull()).imported).toBe(7);
  const d = await buildDigest(w.actor.dal);
  expect(d).toMatchObject({ messages: 3, since: '2099-01-01' });
  const texts = d.lines.map((l) => l.text);
  expect(texts).toContain('3 incoming items were sorted as: A question or request from a client or supplier');
  expect(texts).toContain('2 of those came from a@supplier.test');
  expect(texts).toContain('1 of those came from b@supplier.test');
  expect(texts).toContain('2 of those were followed by a reply from the business, usually within 4 hours'); // 3 hours and 5 hours
  const known = new Set((await w.actor.dal.find<{ id: string }>('source_documents')).map((x) => `source_document:${x.id}`));
  for (const l of d.lines) { expect(l.sources.length).toBeGreaterThan(0); for (const s of l.sources) expect(known.has(s)).toBe(true); }
  expect(d.lines[0].sources).toHaveLength(3);
  // The message sent about nothing that came in is not "who writes in".
  expect(texts.join(' ')).not.toContain(BOX);

  // A privacy rule kept something in the third message out: that message is left out whole, and nothing says so.
  const gone = await docOf(w.actor, 'in3');
  await logWithheld(w.actor, 'system', 'phone', `source_document:${gone}`);
  const after = await buildDigest(w.actor.dal);
  expect(after.messages).toBe(2);
  expect(after.lines[0].text.startsWith('2 incoming items')).toBe(true);
  expect(after.lines.map((l) => l.text)).toContain('1 of those came from a@supplier.test');
  expect(JSON.stringify(after)).not.toContain(gone);
  expect(JSON.stringify(after).toLowerCase()).not.toContain('withheld');
});

test('a draft from evidence shows evidence per step, asks one page, keeps what was ticked Unconfirmed, and audits the answers', async () => {
  const db = await appDb();
  const w = await world(db);
  await w.pull();
  const digest = await buildDigest(w.actor.dal);
  const drafter: Drafter & { seen?: unknown } = {
    model: 'stub-model', promptVersion: 'stub-prompt',
    async draft(req) { drafter.seen = req.digest; return { definition: dfn(), evidence: { s1: [1, 2], s2: [], s3: [99, 1], s4: [1] } }; },
  };
  const r = await draftFromEvidence(w.actor, drafter, digest);
  expect(r.status).toBe('drafted');
  if (r.status !== 'drafted') return;
  expect(drafter.seen).toEqual(digest); // the Builder got the digest
  const rev = await stepReviews(w.actor.dal, r.versionId);
  expect(rev.get('s1')?.evidence).toContain('Seen 3 times since 2099-01-01');
  expect(rev.get('s2')?.evidence).toBeNull(); // nothing backs this step
  expect(rev.get('s3')?.evidence).toContain('3 incoming items'); // line 99 does not exist and is ignored
  expect([...rev.values()].some((x) => x.confirmed)).toBe(false);

  const open = async () => (await workInbox(w.actor)).filter((c) => c.kind === 'step_question');
  expect(await open()).toHaveLength(1); // one page, not five questions
  const page = (await open())[0];
  expect(page.steps.map((x) => x.label)).toEqual(['Read the request', 'Draft a reply', 'Check the reply with you', 'Record the request', 'Tell the team']);
  expect(page.steps[1].evidence).toBeNull(); // nothing backs this step
  // an employee cannot answer
  const emp = await addMember(db, w.actor, 'e@x.test', 'employee');
  await expect(answerStep(await authenticate(db, emp.token), page.id, 'yes')).rejects.toThrow(/admin/);
  expect(await workInbox(await authenticate(db, emp.token))).toEqual([]);
  // one tap: everything is right except the step that was ticked
  await answerStep(w.actor, page.id, 'yes', ['s2']);
  expect(await open()).toEqual([]);
  const final = await stepReviews(w.actor.dal, r.versionId);
  expect([...final.entries()].map(([k, v]) => [k, v.confirmed]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))).toEqual([['s1', true], ['s2', false], ['s3', true], ['s4', true], ['s5', true]]); // only Yes confirms
  const answered = (await listAudit(w.actor.dal)).filter((e) => (e as { action: string }).action === 'workflow.step_answered');
  expect(answered.map((e) => (e as { after: { answer: string } }).after.answer)).toEqual(['yes', 'change', 'yes', 'yes', 'yes']);
  await expect(answerStep(w.actor, page.id, 'yes')).rejects.toThrow(/already/);
});

test('a long plan is asked a page at a time; "Not sure" leaves a step Unconfirmed and it is not asked again', async () => {
  const db = await appDb();
  const w = await world(db);
  await w.pull();
  const digest = await buildDigest(w.actor.dal);
  const long = (): Definition => ({ ...dfn(), steps: Array.from({ length: 9 }, (_, i) => ({ id: `s${i + 1}`, type: 'log' as const, label: `Step number ${i + 1}` })) });
  const drafter: Drafter = { model: 'stub-model', promptVersion: 'stub', async draft() { return { definition: long(), evidence: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`s${i + 1}`, [1]])) }; } };
  const r = await draftFromEvidence(w.actor, drafter, digest);
  if (r.status !== 'drafted') throw new Error('not drafted');
  const open = async () => (await workInbox(w.actor)).filter((c) => c.kind === 'step_question');
  const first = (await open())[0];
  expect(first.steps).toHaveLength(7);
  expect(first.more).toBe(2);
  await answerStep(w.actor, first.id, 'not_sure');
  const second = (await open())[0];
  expect(second.steps.map((x) => x.label)).toEqual(['Step number 8', 'Step number 9']); // the rest, on the next page; "Not sure" ones are not asked again
  expect([...(await stepReviews(w.actor.dal, r.versionId)).values()].some((x) => x.confirmed)).toBe(false);
});

test('beside the people nothing is sent, changed or put on an approval card; a match, a difference and a miss are told apart, and one of each asks nothing', async () => {
  const db = await appDb();
  const w = await world(db, { shadow: true });
  const before = (await w.actor.dal.find('approvals')).length;
  await w.pull();
  // Three real triggers ran the draft, which is not live, in practice mode.
  const runs = await w.actor.dal.find<{ sandbox: boolean; dry_run: boolean; status: string }>('runs');
  expect(runs).toHaveLength(3);
  expect(runs.every((r) => !r.sandbox && r.dry_run && r.status === 'closed')).toBe(true);
  expect(w.spies.n).toEqual({ extract: 3, draft: 3, update_record: 0, notify: 0 }); // acting steps were only described
  expect(await w.actor.dal.find('approvals')).toHaveLength(before); // no approval card
  expect(w.fetch).not.toHaveBeenCalled();
  expect(w.server.commands.filter((c) => /^(UID )?(STORE|COPY|APPEND|EXPUNGE)|^SELECT/.test(c))).toEqual([]);
  const [wfRow] = await w.actor.dal.find<{ active_version_id: unknown; dry_run: boolean }>('workflows', { id: w.wf });
  expect(wfRow).toMatchObject({ active_version_id: null, dry_run: true });

  const proposals = await w.actor.dal.find<{ proposal: { text: string } }>('shadow_runs');
  expect(proposals).toHaveLength(3);
  expect(proposals[0].proposal.text).toContain('Draft a reply: The quote is attached.');
  expect(proposals[0].proposal.text).toContain('Record the request'); // an acting step is described, not run

  expect(await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent)).toEqual({ compared: 2, byHand: 1, noneSeen: 0 });
  const status = async () => Object.fromEntries((await w.actor.dal.find<{ thread_key: string; status: string }>('shadow_runs')).map((r) => [r.thread_key, r.status]));
  expect(await status()).toEqual({ '<in1@m.test>': 'same', '<in2@m.test>': 'different', '<in3@m.test>': 'waiting' });
  const cards = async () => (await workInbox(w.actor)).filter((c) => c.kind !== 'step_question');
  expect(await cards()).toEqual([]); // one difference and one thing done by hand: nobody is asked anything yet
  expect(await w.actor.dal.find('done_by_hand')).toHaveLength(1); // but it is kept
  expect(await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent)).toEqual({ compared: 0, byHand: 0, noneSeen: 0 }); // nothing twice
  // the words of the message went to Jev but are not in its record
  const kept = JSON.stringify(await w.actor.dal.find('jev_predictions')) + JSON.stringify(await listAudit(w.actor.dal));
  expect(kept).not.toContain('ALTERNATIVE');

  // Nothing waits for ever: with no setting, a run no person answered is "none seen" after the default (48 hours). An admin can change it.
  expect((await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent, new Date(Date.now() + 2 * 3_600_000))).noneSeen).toBe(0);
  expect((await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent, new Date(Date.now() + 49 * 3_600_000))).noneSeen).toBe(1);
  await setShadowWait(w.actor, 1);

  expect(await shadowReport(w.actor)).toEqual({ runs: 3, same: 1, different: 1, noneSeen: 1, waiting: 0, undecided: 0, matchRate: 0.5, byHand: 1, coverage: 2 / 3 });
});

test('questions are kept few: a repeated difference is one card, a pattern of hand-done work is one offer, and nobody is asked more than the daily cap', async () => {
  const db = await appDb();
  const mail = copyOf(MAIL);
  mail.Sent.messages.push({ uid: 5, raw: eml({ mid: 'r3', from: BOX, date: '1 Jan 2099 18:00:00 +0000', refs: 'in3', body: 'ALTERNATIVE: I will call them instead.' }) });
  const w = await world(db, { shadow: true, mail });
  await w.pull();
  await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent);
  const cards = async () => (await workInbox(w.actor)).filter((c) => c.kind !== 'step_question');
  // Two differences: ONE card, saying how many.
  expect((await cards()).map((c) => c.kind)).toEqual(['shadow_difference']);
  expect((await cards())[0].change).toContain('differently 2 times');
  expect(await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent)).toMatchObject({ compared: 0 });
  expect(await cards()).toHaveLength(1); // not asked again while it is open
  // One answer settles every one of them.
  await answerShadow(w.actor, (await cards())[0].id, 'theirs');
  expect(await w.actor.dal.find('shadow_runs', { resolution: 'theirs' })).toHaveLength(2);
  expect(await cards()).toEqual([]);

  // Hand-done work: one silent record so far. Four more make a pattern; then ONE offer.
  for (let i = 0; i < 4; i++) await w.actor.dal.insert('done_by_hand', { id: randomUUID(), source_ref: `source_document:${randomUUID()}`, thread_key: `<x${i}@m.test>` });
  await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent);
  const offer = (await cards())[0];
  expect(offer.kind).toBe('done_by_hand');
  expect(offer.change).toContain('5 things by hand');
  await answerByHand(w.actor, offer.id, 'yes');
  expect(await w.actor.dal.find('done_by_hand', { normal: 'yes' })).toHaveLength(5); // all counted once
  await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent);
  expect(await cards()).toEqual([]); // no new offer until a new pattern builds

  // The daily cap: three questions today already, so a fourth waits for tomorrow.
  expect(MAX_ASKS_PER_DAY).toBe(3);
  for (let i = 0; i < 4; i++) await w.actor.dal.insert('done_by_hand', { id: randomUUID(), source_ref: `source_document:${randomUUID()}`, thread_key: `<y${i}@m.test>` });
  await w.actor.dal.insert('done_by_hand', { id: randomUUID(), source_ref: `source_document:${randomUUID()}`, thread_key: '<y9@m.test>' });
  for (let i = 0; i < 2; i++) await w.actor.dal.insert('inbox_items', { id: randomUUID(), kind: 'shadow_difference', ref_id: randomUUID(), detail: { change: 'x' }, status: 'resolved' });
  await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent);
  expect(await cards()).toEqual([]); // 3 asked today (the difference card, the offer, and these): no more today
  expect((await w.actor.dal.find<{ kind: string; created_at: string }>('inbox_items')).filter((i) => ['shadow_difference', 'done_by_hand', 'step_question'].includes(i.kind)).length).toBe(MAX_ASKS_PER_DAY + 1);
});

test('nobody asks for the first draft: once enough mail is read the Builder drafts a workflow by itself, and the admin sees one page', async () => {
  const db = await appDb();
  const calls: unknown[] = [];
  const drafter: Drafter = { model: 'stub-model', promptVersion: 'stub', async draft(req) { calls.push(req.digest); return { definition: dfn(), evidence: { s1: [1], s2: [1], s3: [1], s4: [1], s5: [1] } }; } };
  const w = await world(db, { shadow: false, auto: true });
  w.deps.drafter = drafter;
  await w.pull(); // 3 incoming messages: not enough to say what the business does
  expect(calls).toHaveLength(0);
  expect((await w.actor.dal.find<{ name: string }>('workflows')).filter((x) => x.name !== 'Answer requests')).toEqual([]);
  // enough: ten messages in the digest
  const { autoDraft: autoDraftMain } = await import('../workflows/design.ts');
  for (let i = 0; i < 8; i++) await w.actor.dal.insert('mail_messages', { id: randomUUID(), connection_id: w.id, provider: 'mail.example.test', folder: 'INBOX', uid: 100 + i, message_id: `<fill${i}@m.test>`, document_id: (await w.actor.dal.find<{ document_id: string }>('mail_messages'))[0].document_id, sender: 'a@supplier.test', thread_key: `<fill${i}@m.test>`, sent_at: new Date().toISOString() });
  expect(await autoDraftMain(w.actor.dal, drafter)).toBe(true);
  expect(calls).toHaveLength(1);
  const drafted = (await w.actor.dal.find<{ name: string; active_version_id: string | null }>('workflows')).filter((x) => x.name !== 'Answer requests');
  expect(drafted).toHaveLength(1);
  expect(drafted[0].active_version_id).toBeNull(); // only a draft: it goes live through the usual approval
  const cards = (await workInbox(w.actor)).filter((c) => c.kind === 'step_question');
  expect(cards).toHaveLength(1); // one page of questions, all steps ready to accept
  expect(cards[0].steps).toHaveLength(5);
  expect(await autoDraftMain(w.actor.dal, drafter)).toBe(false); // nothing is drafted twice
  expect(calls).toHaveLength(1);
});

test('nobody turns anything on: folders are chosen, the newest draft of a workflow is shadowed, and what people sent is compared after every pull', async () => {
  const db = await appDb();
  const w = await world(db, { auto: true, jev: sameOrDifferent });
  const [box] = await w.actor.dal.find<{ folders: string[]; sent_folders: string[] }>('mailboxes');
  expect(box.folders).toEqual([]); // nobody chose anything...
  expect((await w.pull()).imported).toBe(7); // ...and it is read anyway: the inbox and the sent folder
  const [after] = await w.actor.dal.find<{ folders: string[]; sent_folders: string[] }>('mailboxes');
  expect(after).toMatchObject({ folders: ['INBOX', 'Sent'], sent_folders: ['Sent'] });
  expect((await listAudit(w.actor.dal)).some((e) => (e as { action: string; after?: { automatic?: boolean } }).action === 'mailbox.folders_set' && (e as { after: { automatic?: boolean } }).after.automatic)).toBe(true);
  // the workflow's draft ran beside the people with no switch pressed, and the comparison happened by itself
  expect(await w.actor.dal.find('shadow_runs')).toHaveLength(3);
  const status = Object.fromEntries((await w.actor.dal.find<{ thread_key: string; status: string }>('shadow_runs')).map((r) => [r.thread_key, r.status]));
  expect(status).toEqual({ '<in1@m.test>': 'same', '<in2@m.test>': 'different', '<in3@m.test>': 'waiting' });
  // an admin can still switch one off
  const w2 = await world(await appDb(), { auto: true, jev: sameOrDifferent });
  await setShadow(w2.actor, w2.versionId, false);
  await w2.pull();
  expect(await w2.actor.dal.find('shadow_runs')).toEqual([]);
});

test('a failing step in a shadow run still makes no card', async () => {
  const db = await appDb();
  const w = await world(db);
  const r = await shadowRun(w.actor.dal, w.versionId, { type: 'new_email' }, { extract: async () => { throw new Error('could not read it'); } });
  expect(r.status).toBe('needs_person');
  expect(await w.actor.dal.find('approvals')).toHaveLength(0);
  // a trigger the workflow does not start from is refused
  await expect(shadowRun(w.actor.dal, w.versionId, { type: 'manual' })).rejects.toThrow(/does not start/);
});

test('with Jev unavailable the comparisons stay open for a person and nothing is guessed', async () => {
  const db = await appDb();
  const w = await world(db, { shadow: true });
  await w.pull();
  expect(await scanShadow(w.actor.dal, w.deps.st, jevDown)).toMatchObject({ compared: 2 });
  const rows = await w.actor.dal.find<{ status: string }>('shadow_runs');
  expect(rows.filter((r) => r.status === 'undecided')).toHaveLength(2);
  expect(rows.some((r) => r.status === 'same' || r.status === 'different')).toBe(false);
  expect(await w.actor.dal.find('jev_predictions')).toEqual([]);
  const open = (await workInbox(w.actor)).filter((c) => c.kind === 'shadow_difference');
  expect(open).toHaveLength(1); // two open comparisons, one question
  expect(open[0].undecided).toBe(true);
  expect(await shadowReport(w.actor)).toMatchObject({ undecided: 2, same: 0, different: 0, matchRate: null });
  await answerShadow(w.actor, open[0].id, 'same'); // a person decides, once, for both
  expect(await shadowReport(w.actor)).toMatchObject({ undecided: 0, same: 2 });
});

test('nothing is broken down by person: no column, number or page carries one', async () => {
  const db = await appDb();
  const w = await world(db, { shadow: true });
  const emp = await addMember(db, w.actor, 'e@x.test', 'employee');
  await w.pull();
  await scanShadow(w.actor.dal, w.deps.st, sameOrDifferent);
  const cols = (await db.query<{ table_name: string; column_name: string }>(`SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('shadow_runs', 'done_by_hand')`)).rows;
  expect(cols.length).toBeGreaterThan(8);
  expect(cols.filter((c) => /profile|person|employee|user|author|actor|owner|mailbox|connection|sender|decided_by|created_by/.test(c.column_name))).toEqual([]);
  const report = await shadowReport(w.actor);
  expect(Object.values(report).every((v) => v === null || typeof v === 'number')).toBe(true);
  // the page that shows the report
  const view = await operationsView(w.actor);
  const html = operationsBody({ lang: 'en', path: '/business' }, view);
  expect(html).toContain('Running beside your people');
  for (const who of ['a@x.test', 'e@x.test', 'Admin', BOX]) expect(html).not.toContain(who);
  expect(JSON.stringify(view.shadow)).not.toMatch(/@/);
  // an employee gets no report at all
  expect((await operationsView(await authenticate(db, emp.token))).shadow).toBeNull();
  await expect(shadowReport(await authenticate(db, emp.token))).rejects.toThrow();
});

test('cross-tenant: another organisation cannot read or answer any of it', async () => {
  const db = await appDb();
  const w = await world(db, { shadow: true });
  await w.pull();
  await scanShadow(w.actor.dal, w.deps.st, jevDown); // two open comparisons make one question
  const other = await org(db, 'b@y.test');
  for (const table of ['step_reviews', 'shadow_runs', 'done_by_hand', 'inbox_items']) expect(await other.actor.dal.find(table)).toEqual([]);
  expect(await workInbox(other.actor)).toEqual([]);
  expect(await shadowReport(other.actor)).toMatchObject({ runs: 0, byHand: 0, matchRate: null, coverage: null });
  const mine = (await workInbox(w.actor))[0];
  await expect(answerShadow(other.actor, mine.id, 'mine')).rejects.toThrow();
  await expect(answerByHand(other.actor, mine.id, 'yes')).rejects.toThrow();
  await expect(setShadow(other.actor, w.versionId, true)).rejects.toThrow(/No such version/);
});

test('the Inbox cards, the folded report and the Settings note work on the pages', async () => {
  const db = await appDb();
  const w = await world(db, { shadow: true });
  await w.pull();
  await scanShadow(w.actor.dal, w.deps.st, jevDown);
  for (let i = 0; i < 4; i++) await w.actor.dal.insert('done_by_hand', { id: randomUUID(), source_ref: `source_document:${randomUUID()}`, thread_key: `<z${i}@m.test>` });
  await scanShadow(w.actor.dal, w.deps.st, jevDown);
  await addMember(db, w.actor, 'e@x.test', 'employee');
  const server = await listen(db, storage(), 0, { jev: jevDown, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => '' }, assist: w.deps.assist });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session = () => {
    const jar: Record<string, string> = {};
    return async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
  };
  try {
    const admin = session();
    await admin('/login', { email: 'a@x.test', password: PW, code: totpNow(w.secret) });
    const inbox = (await admin('/inbox?all=1')).text;
    expect(inbox).toContain('Mine is right');
    expect(inbox).toContain('Want me to prepare them for you?');
    expect(inbox).toContain('differently 2 times');
    expect(inbox).toContain('Draft a reply: The quote is attached.');
    expect(inbox).toMatch(/href="\/sources\/[0-9a-f-]{36}"/);
    const cards = await workInbox(w.actor);
    const diff = cards.find((c) => c.kind === 'shadow_difference')!;
    expect((await admin(`/inbox/work/${diff.id}/theirs`, {})).res.status).toBe(303);
    expect((await admin(`/inbox/work/${diff.id}/theirs`, {})).res.status).toBe(400); // answered once
    expect((await admin('/inbox')).text).not.toContain('Mine is right');
    const biz = (await admin('/business')).text;
    expect(biz).toContain('Running beside your people');
    expect(biz).toContain('Match rate');
    expect(biz).not.toContain(BOX);

    const staff = session();
    await staff('/login', { email: 'e@x.test', password: PW });
    expect((await staff('/inbox')).text).not.toContain('Want me to prepare them for you?');
    expect((await staff('/business')).text).not.toContain('Running beside your people');
    const settings = (await staff('/settings')).text;
    expect(settings).toContain('Which mailboxes the business reads, and why');
    expect(settings).toContain(BOX);
    expect((await staff(`/inbox/work/${(cards.find((c) => c.kind === 'done_by_hand')!).id}/yes`, {})).res.status).toBe(400); // not an admin
  } finally { server.close(); }
});

test('new mail starts the live workflow by itself: after a pull each incoming conversation has one run, sent mail starts none, and a second pull adds none', async () => {
  const db = await appDb();
  const yes: Jev = { threshold: 0.7, client: { call: async (state, qs) => {
    const keys = Object.keys((qs.q as { criteria: object }).criteria);
    return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: keys.includes('yes') ? 'yes' : keys[0], confidence: 0.95 } } };
  } } };
  const w = await world(db, { jev: yes });
  w.deps.writer = { model: 'stub', promptVersion: 'stub', write: async () => 'A drafted reply.' };
  await sandboxRun(w.actor.dal, w.versionId);
  await approve(w.actor, await requestWorkflowActivation(w.actor, w.versionId)); // the workflow is live (in practice mode)
  await w.pull();
  const runs = await w.actor.dal.find<{ trigger: { thread_key: string }; sandbox: boolean; dry_run: boolean }>('runs');
  const real = runs.filter((r) => !r.sandbox && r.dry_run && r.trigger.thread_key);
  expect(real.map((r) => r.trigger.thread_key).sort()).toEqual(['<in1@m.test>', '<in2@m.test>', '<in3@m.test>']); // one per incoming conversation, none for what people sent
  await w.pull();
  expect((await w.actor.dal.find('runs')).length).toBe(runs.length);
});

test('the business is learned from what people add as well as from mail: uploads in chat or Memory count as evidence, unless a privacy rule keeps them out', async () => {
  const db = await appDb();
  const w = await world(db);
  await w.pull();
  const before = await buildDigest(w.actor.dal);
  expect(before.uploads).toBe(0);
  expect(before.lines.some((l) => l.text.includes('added by people'))).toBe(false);
  const a = await ingest(w.actor, w.deps.st, { filename: 'price-list.txt', bytes: Buffer.from('Widget A 4.20 USD') });
  const b = await ingest(w.actor, w.deps.st, { filename: 'terms.txt', bytes: Buffer.from('Payment within 30 days.') });
  const c = await ingest(w.actor, w.deps.st, { filename: 'private.txt', bytes: Buffer.from('Something the rules keep out.') });
  await logWithheld(w.actor, 'system', 'phone', `source_document:${c.id}`);
  const d = await buildDigest(w.actor.dal);
  expect(d.uploads).toBe(2); // the one a rule kept out is left out whole, and nothing says so
  const line = d.lines.find((l) => l.text.includes('added by people'))!;
  expect(line.text).toBe('2 documents were added by people (2 text)');
  expect(line.sources).toEqual([`source_document:${a.id}`, `source_document:${b.id}`].sort());
  expect(d.messages).toBe(before.messages); // mail is counted separately
  expect(JSON.stringify(d)).not.toContain(c.id);
  // and they count toward drafting the first plan
  const { AUTO_DRAFT_AFTER_MESSAGES } = await import('../config/asks.ts');
  expect(d.messages + d.uploads).toBeLessThan(AUTO_DRAFT_AFTER_MESSAGES);
});

test('a plan that rests on too little is not shown: the Builder says there is not enough yet instead of drafting generic steps', async () => {
  const db = await appDb();
  const w = await world(db);
  await w.pull();
  const digest = await buildDigest(w.actor.dal);
  const versionsBefore = (await w.actor.dal.find('workflow_versions')).length;
  const generic: Drafter = { model: 'stub', promptVersion: 'stub', async draft() { return { definition: dfn(), evidence: { s1: [1] } }; } }; // 1 of 5 steps cites anything
  const r = await draftFromEvidence(w.actor, generic, digest);
  expect(r).toMatchObject({ status: 'unclear', message: expect.stringContaining('not enough in your mail and documents yet') });
  expect(await w.actor.dal.find('workflow_versions')).toHaveLength(versionsBefore); // nothing was drafted, nothing to question
  expect(await workInbox(w.actor)).toEqual([]);
  const grounded: Drafter = { model: 'stub', promptVersion: 'stub', async draft() { return { definition: dfn(), evidence: { s1: [1], s2: [1], s3: [2] } }; } }; // 3 of 5
  expect((await draftFromEvidence(w.actor, grounded, digest)).status).toBe('drafted');
});

test('half is only the floor: under 80% the Builder gets one more try and the better draft wins; the card says how much rests on what was seen', async () => {
  const db = await appDb();
  const w = await world(db);
  await w.pull();
  const digest = await buildDigest(w.actor.dal);
  const seen: (string[] | undefined)[] = [];
  const drafter: Drafter = { model: 'stub', promptVersion: 'stub', async draft(req) {
    seen.push(req.uncited);
    // first try: 3 of 5 steps rest on evidence (60%, over the floor but under the target). Told which ones do not, it cites them all.
    return req.uncited ? { definition: dfn(), evidence: { s1: [1], s2: [1], s3: [2], s4: [1], s5: [2] } } : { definition: dfn(), evidence: { s1: [1], s2: [1], s3: [2] } };
  } };
  const r = await draftFromEvidence(w.actor, drafter, digest);
  expect(r.status).toBe('drafted');
  expect(seen).toEqual([undefined, ['s4', 's5']]); // the second try was told exactly which steps rest on nothing
  const card = (await workInbox(w.actor)).find((c) => c.kind === 'step_question')!;
  expect(card.change).toContain('5 of 5 steps rest on what I saw');

  // a worse second try is not used; a failing one does not stop the first
  const w2 = await world(await appDb());
  await w2.pull();
  const d2 = await buildDigest(w2.actor.dal);
  let calls = 0;
  const flaky: Drafter = { model: 'stub', promptVersion: 'stub', async draft() { calls++; if (calls === 2) throw new Error('down'); return { definition: dfn(), evidence: { s1: [1], s2: [1], s3: [2] } }; } };
  expect((await draftFromEvidence(w2.actor, flaky, d2)).status).toBe('drafted');
  expect((await workInbox(w2.actor)).find((c) => c.kind === 'step_question')!.change).toContain('3 of 5 steps rest on what I saw');
  expect(calls).toBe(2); // one extra try, never more
});

test('reading the mailbox opens a client session for a sender Jev calls a client, joins their later mail to it, and leaves other senders alone', async () => {
  const db = await appDb();
  const jev: Jev = { threshold: 0.7, client: { call: async (state) => {
    const sender = (state as { sender?: string }).sender;
    return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: sender ? (sender === 'a@supplier.test' ? 'client' : 'other') : 'same', confidence: 0.95 } } };
  } } };
  const w = await world(db, { auto: true, jev });
  await w.pull();
  const clients = await w.actor.dal.find<{ id: string; name: string; email: string }>('counterparties', { type: 'client' });
  expect(clients.map((c) => [c.name, c.email])).toEqual([['Supplier A', 'a@supplier.test']]);
  const [th] = await w.actor.dal.find<{ id: string; client_id: string }>('chat_threads');
  expect(th.client_id).toBe(clients[0].id);
  const said = (await w.actor.dal.find<{ content: string; thread_id: string }>('chat_messages')).filter((m) => m.thread_id === th.id);
  expect(said).toHaveLength(2); // in1 opened it, in3 joined it
  expect(said.every((m) => m.content.includes('a@supplier.test'))).toBe(true);
  expect(said.some((m) => m.content.includes('b@supplier.test'))).toBe(false);
  // our own sent mail never opens a session
  expect((await w.actor.dal.find('counterparties', { type: 'client' }))).toHaveLength(1);
});
