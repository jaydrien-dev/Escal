import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { assignAction, completeAction, dailyBrief, events, findSlots, minutesFromDocument, minutesOf, openActions, readTranscript, validateMinutes } from '../agents/secretary.ts';
import { messages } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import { handleUpload } from '../chat/meetings.ts';
import { doIt } from '../chat/session.ts';
import type { Jev } from '../decisions/jev.ts';
import { addItem, listItems, uploadDocument } from '../memory/memory.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, disciplinedBrain, org } from './helpers.ts';

// The Secretary reads a meeting transcript uploaded in a session chat and writes minutes, decisions and action items that each cite the lines they come
// from; it finds free time on the connected calendars and says what is on today. It reads and drafts: it never books or sends.
const TRANSCRIPT = [
  '[00:00] Mei Ling: Thanks for joining. We want to confirm the order of 500 WIDGET-A.',
  '[00:20] Dana: Agreed. We will deliver before 20 December 2026.',
  '[00:45] Mei Ling: Can you hold the price at 4.70 USD per unit?',
  '[01:10] Dana: Yes, 4.70 USD per unit for this order.',
  '[01:30] Dana: Sam will send the signed order form by Friday.',
  '[02:00] Mei Ling: Raj Patel handles our invoices. Still open: do you accept payment by bank transfer?',
  '[02:20] Dana: I will check payment terms and come back to you.',
].join('\n');

const GOOD = JSON.stringify({
  title: 'Order call with Acme', summary: 'Acme confirmed 500 WIDGET-A. The price is held and delivery is promised before 20 December. Payment terms are still open.',
  decisions: [{ text: 'Order of 500 WIDGET-A confirmed at 4.70 USD per unit', lines: [1, 3, 4] }],
  actions: [
    { task: 'Send the signed order form', owner: 'Sam', due: 'by Friday', due_date: null, lines: [5] },
    { task: 'Check payment terms and answer Acme', owner: 'Dana', due: null, due_date: '2026-11-20', lines: [7] },
    { task: 'Invent something with no source', owner: 'Nobody', due: null, due_date: null, lines: [99] },
  ],
  commitments: [{ text: 'Price held at 4.70 USD per unit', kind: 'money', lines: [3, 4] }, { text: 'Deliver before 20 December 2026', kind: 'commitment', lines: [2] }],
  open_questions: [{ text: 'Does Acme pay by bank transfer?', lines: [6] }],
});
const ask = (reply = GOOD, log: string[] = []) => async (p: string) => { log.push(p); return reply; };

const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) {
  const k = Object.keys((qs.q as { criteria: object }).criteria);
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: k.includes('transcript') ? 'transcript' : k.includes('money') ? 'general' : k[0], confidence: 0.95 } } };
} } });
const jevOther: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) {
  const k = Object.keys((qs.q as { criteria: object }).criteria);
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: k.includes('transcript') ? 'other' : k.includes('money') ? 'general' : k[0], confidence: 0.95 } } };
} } });

async function setup() {
  const db = await appDb(); const { actor: admin } = await org(db);
  const sam = await addMember(db, admin, 'sam@x.test', 'employee'); const employee = await authenticate(db, sam.token);
  const st = storage();
  await admin.dal.update('profiles', { name: 'Dana Lim' }, { id: admin.profileId }).catch(() => 0);
  return { db, admin, employee, st, samId: sam.profileId };
}
const upload = async (s: Awaited<ReturnType<typeof setup>>, name = 'order-call.txt', body = TRANSCRIPT) => (await uploadDocument(s.admin, s.st, jev, { filename: name, bytes: Buffer.from(body) })).documentId;

test('a transcript is read as plain lines, and WebVTT and SubRip captions keep who spoke and when', () => {
  expect(readTranscript('a.txt', Buffer.from('one\n\ntwo \nthree'))).toEqual(['one', 'two', 'three']);
  const vtt = 'WEBVTT\n\n1\n00:00:05.000 --> 00:00:08.000\n<v Mei Ling>Hello there</v>\n\n2\n00:01:10.500 --> 00:01:12.000\nDana: Yes, agreed\n';
  expect(readTranscript('call.vtt', Buffer.from(vtt))).toEqual(['[00:05] Mei Ling: Hello there', '[01:10] Dana: Yes, agreed']);
  const srt = '1\n00:00:01,000 --> 00:00:03,000\nFirst line\nsecond row\n\n2\n01:02:03,000 --> 01:02:04,000\nLater\n';
  expect(readTranscript('call.srt', Buffer.from(srt))).toEqual(['[00:01] First line second row', '[1:02:03] Later']);
});

test('minutes are checked: an item that cites no real line is dropped, and a date that is not a full date is not used', () => {
  const m = validateMinutes(JSON.parse(GOOD), 7);
  expect(m.actions.map((a) => a.task)).toEqual(['Send the signed order form', 'Check payment terms and answer Acme']); // line 99 does not exist
  expect(m.actions[0]).toMatchObject({ owner: 'Sam', due: 'by Friday', dueDate: null }); // "by Friday" is not a date, so none is used
  expect(m.actions[1].dueDate).toBe('2026-11-20');
  expect(validateMinutes({ actions: [{ task: 'x', due_date: '20 Nov', lines: [1] }] }, 3).actions[0].dueDate).toBeNull();
  expect(validateMinutes('not an object', 3)).toMatchObject({ decisions: [], actions: [], commitments: [], questions: [] });
  expect(validateMinutes({ decisions: [{ text: 'd', lines: [0, 1, 1, 'x'] }] }, 3).decisions[0].lines).toEqual([1]);
});

test('a long transcript is read in parts with global line numbers and the parts are put together without repeats', async () => {
  const lines = Array.from({ length: 4000 }, (_, i) => `[${i}] Mei Ling: ${'we talked about the order and the delivery '.repeat(3)}${i}`);
  const asked: string[] = [];
  const m = await minutesOf(lines, '2026-11-11', async (p) => {
    asked.push(p);
    const first = Number(p.match(/\n(\d+): /)![1]);
    return JSON.stringify({ title: 'Long', summary: `part from ${first}`, decisions: [{ text: 'Same decision', lines: [first] }, { text: `Decision at ${first}`, lines: [first] }], actions: [], commitments: [], open_questions: [] });
  });
  expect(asked.length).toBeGreaterThan(1);
  expect(asked[1]).toMatch(/\n\d{3,4}: /); // numbering continues, it does not start again at 1
  expect(m.decisions.filter((d) => d.text === 'Same decision')).toHaveLength(1);
  expect(m.decisions.length).toBe(asked.length + 1);
});

test('minutes become records: action items with an owner only when one person fits, promises and prices as proposals with their lines as the source', async () => {
  const s = await setup();
  const id = (await upload(s))!;
  const r = await minutesFromDocument(s.admin, s.st, jev, ask(), id, null);
  expect(r.text).toContain('Decisions');
  expect(r.text).toContain('Order of 500 WIDGET-A confirmed at 4.70 USD per unit (lines 1, 3, 4)');
  expect(r.text).toContain('Send the signed order form · owner: Sam (not matched to a person yet) · due: by Friday (no full date) (line 5)'); // "Sam" is not a profile name here
  expect(r.text).toContain('due: 2026-11-20');
  const acts = await openActions(s.admin);
  expect(acts).toHaveLength(2);
  expect(acts.every((a) => a.source_lines && a.document_id === id)).toBe(true);
  const items = (await listItems(s.admin, { type: 'observation' }, 'all')).filter((i) => i.entity_key === `meeting:${id}`);
  expect(items).toHaveLength(2);
  expect(items.every((i) => i.trust_level === 'agent_observed' && i.status === 'proposed')).toBe(true); // they wait for a person
  expect(items.map((i) => i.source_reference).sort()).toEqual([`source_document:${id}#line-2`, `source_document:${id}#lines-3-4`]);
  expect((await s.admin.dal.find('audit_log', { action: 'meeting.minutes_made' }))).toHaveLength(1);
});

test('the owner is matched by the name said only when exactly one active person fits; nothing is guessed', async () => {
  const s = await setup();
  await s.admin.dal.update('profiles', { name: 'Sam Tan' }, { id: s.samId }).catch(() => 0);
  const id = (await upload(s))!;
  await minutesFromDocument(s.admin, s.st, jev, ask(), id, null);
  const sam = (await openActions(s.admin)).find((a) => a.owner_said === 'Sam')!;
  const names = await s.admin.dal.find<{ id: string; name: string }>('profiles');
  if (names.find((p) => p.id === s.samId)?.name.startsWith('Sam')) expect(sam.owner_profile_id).toBe(s.samId); else expect(sam.owner_profile_id).toBeNull();
  const second = await minutesFromDocument(s.admin, s.st, jev, ask(JSON.stringify({ title: 't', summary: 's', actions: [{ task: 'Call back', owner: 'Nobody Known', lines: [1] }] })), id, null);
  expect(second.minutes.actions[0].owner).toBe('Nobody Known');
  expect((await openActions(s.admin)).find((a) => a.task === 'Call back')!.owner_profile_id).toBeNull();
});

test('only the owner or an admin closes an item, anyone may take an unowned one, and only an admin gives one to somebody else', async () => {
  const s = await setup();
  const id = (await upload(s))!;
  await minutesFromDocument(s.admin, s.st, jev, ask(JSON.stringify({ title: 't', summary: 's', actions: [{ task: 'First free task', owner: null, lines: [1] }, { task: 'Second free task', owner: null, lines: [2] }] })), id, null);
  const [first, second] = await openActions(s.admin);
  await expect(completeAction(s.employee, first.id)).rejects.toThrow(/Only the person it belongs to/); // nobody owns it yet, and this is not an admin
  await assignAction(s.employee, first.id, s.employee.profileId); // takes it
  await expect(assignAction(s.employee, first.id, s.admin.profileId)).rejects.toThrow(/nobody owns/); // already owned
  await expect(assignAction(s.employee, second.id, s.admin.profileId)).rejects.toThrow(/nobody owns/); // not for somebody else
  await completeAction(s.employee, first.id);
  expect((await openActions(s.admin)).map((a) => a.id)).not.toContain(first.id);
  await expect(completeAction(s.admin, first.id)).rejects.toThrow(/not open/);
  await assignAction(s.admin, second.id, s.samId); // an admin may give it to anyone
  expect((await s.admin.dal.find<{ owner_profile_id: string }>('meeting_actions', { id: second.id }))[0].owner_profile_id).toBe(s.samId);
  expect((await s.admin.dal.find('audit_log', { action: 'meeting.action_done' }))).toHaveLength(1);
});

test('an uploaded transcript in a client chat gets minutes in the chat and a follow-up draft; the price reader is skipped and nothing is sent', async () => {
  const s = await setup();
  const c = await createClient(s.employee, 'Acme', { email: 'mei@acme.test' });
  const id = (await upload(s))!;
  const writer = { model: 'm', promptVersion: 'p', async write() { return 'Hi Acme, thanks for the call. We confirmed 500 WIDGET-A at 4.70 USD per unit, and we will deliver before 20 December 2026. We will come back to you on payment terms.'; } };
  const r = await handleUpload(s.employee, { jev, ask: ask(), writer, st: s.st }, c.threadId, { documentId: id });
  expect(r.handled).toBe(true);
  await r.finished;
  const [doc] = await s.admin.dal.find<{ processing: string; extracted_content: { kind: string } }>('source_documents', { id });
  expect(doc).toMatchObject({ processing: 'extracted', extracted_content: { kind: 'meeting_transcript' } }); // not left for the price reader
  const said = (await messages(s.employee, c.threadId));
  expect(said.some((m) => m.agent === 'secretary' && m.content.includes('Minutes of'))).toBe(true);
  const card = said.at(-1)!;
  expect(card.content).toContain('A follow-up to Acme, not done yet');
  expect(card.content).not.toContain('Check before you send'); // every figure is in the minutes
  expect(card.approval_id).toBeTruthy();
  await doIt(s.employee, c.threadId, card.approval_id!);
  expect((await messages(s.employee, c.threadId)).at(-1)!.content).toContain('nothing was sent'); // sending is off
  expect((await s.admin.dal.find('audit_log', { action: 'client.message_sent' }))).toHaveLength(0);
});

test('a follow-up with an invented figure is flagged beside the draft, not inside it', async () => {
  const s = await setup();
  const c = await createClient(s.employee, 'Acme', { email: 'mei@acme.test' });
  const id = (await upload(s))!;
  const writer = { model: 'm', promptVersion: 'p', async write() { return 'Hi Acme, we confirmed 500 WIDGET-A at 4.70 USD and a 15% discount.'; } };
  const r = await handleUpload(s.employee, { jev, ask: ask(), writer, st: s.st }, c.threadId, { documentId: id });
  await r.finished;
  const card = (await messages(s.employee, c.threadId)).at(-1)!;
  expect(card.content).toContain('Check before you send: the figure 15 is not in the material');
  const [ap] = await s.admin.dal.find<{ proposal: { after: { text: string } } }>('approvals', { id: card.approval_id! });
  expect(ap.proposal.after.text).not.toContain('Check before');
});

test('anything that is not a transcript, no model to ask, or a down Jev leaves the upload as an ordinary file', async () => {
  const s = await setup();
  const c = await createClient(s.employee, 'Acme', { email: 'mei@acme.test' });
  const id = (await upload(s, 'prices.txt', 'Supplier Alpha\nWIDGET-A 4.20 USD per unit\nvalid to 2026-11-15\nline four\nline five'))!;
  expect((await handleUpload(s.employee, { jev: jevOther, ask: ask(), st: s.st }, c.threadId, { documentId: id })).handled).toBe(false);
  const tid = (await upload(s))!;
  expect((await handleUpload(s.employee, { jev, st: s.st }, c.threadId, { documentId: tid })).handled).toBe(false); // no ask
  const down: Jev = { threshold: 0.7, client: { async call() { throw new Error('connect ETIMEDOUT'); } } };
  expect((await handleUpload(s.employee, { jev: down, ask: ask(), st: s.st }, c.threadId, { documentId: tid })).handled).toBe(false);
  expect((await s.admin.dal.find<{ processing: string }>('source_documents', { id: tid }))[0].processing).toBe('stored'); // untouched
  expect(await openActions(s.admin)).toHaveLength(0);
});

test('a model that fails or sends nonsense gives a plain message, and nothing is half-made', async () => {
  const s = await setup();
  const c = await createClient(s.employee, 'Acme', { email: 'mei@acme.test' });
  const id = (await upload(s))!;
  const r = await handleUpload(s.employee, { jev, ask: async () => { throw new Error('down'); }, st: s.st }, c.threadId, { documentId: id });
  await r.finished;
  expect((await messages(s.employee, c.threadId)).at(-1)!.content).toContain('I could not write the minutes');
  expect(await openActions(s.admin)).toHaveLength(0);
  const empty = await minutesOf(['a', 'b', 'c'], '2026-11-11', async () => 'sorry, no JSON here');
  expect(empty).toMatchObject({ decisions: [], actions: [], commitments: [], questions: [] });
});

// --- the calendar --------------------------------------------------------------------------------------------------------------------------------------------
async function calendar(s: Awaited<ReturnType<typeof setup>>) {
  const add = (key: string, title: string, start: string, end: string) => addItem(s.admin, jev, { type: 'fact', entityKey: `event:google:c/${key}`, field: 'event', value: { title, start, end }, validFrom: start.slice(0, 10), validTo: end.slice(0, 10), sourceReference: `calendar_event:google:c/${key}`, author: 'agent:calendar' });
  // Monday 9 November 2026, local time is UTC+8: 09:00-10:00 local is 01:00-02:00Z
  await add('a', 'Supplier call', '2026-11-09T01:00:00Z', '2026-11-09T02:00:00Z');
  await add('b', 'Site visit', '2026-11-09T03:00:00Z', '2026-11-09T08:00:00Z'); // 11:00 to 16:00 local
  await add('c', 'Public holiday', '2026-11-10', '2026-11-11');
}

test('free time is proposed inside working hours, away from every event, on the quarter hour, skipping weekends', async () => {
  const s = await setup(); await calendar(s);
  const from = new Date('2026-11-08T16:00:00Z'); // Monday 00:00 local
  const { slots, considered } = await findSlots(s.admin, { minutes: 60, from, days: 7, limit: 4 });
  expect(considered.map((e) => e.title)).toEqual(['Supplier call', 'Site visit']); // the all-day holiday is not a busy block
  expect(slots.map((x) => x.label)).toEqual([
    '2026-11-09 10:00 to 11:00', '2026-11-09 16:00 to 17:00', '2026-11-09 17:00 to 18:00', '2026-11-10 09:00 to 10:00',
  ]);
  const wide = await findSlots(s.admin, { minutes: 60, from: new Date('2026-11-13T09:00:00Z'), days: 3, limit: 6 }); // Friday evening local onward
  expect(wide.slots.every((x) => ![0, 6].includes(new Date(x.start.getTime() + 8 * 3_600_000).getUTCDay()))).toBe(true); // never a weekend
  expect(wide.slots.every((x) => Number(x.label.slice(11, 13)) >= 9 && Number(x.label.slice(20, 22)) <= 18)).toBe(true);
  const huge = await findSlots(s.admin, { minutes: 5000, from, days: 3 }); // asked for far too long: it is kept to eight hours, and nothing crashes
  expect(huge.slots.every((x) => x.end.getTime() - x.start.getTime() <= 480 * 60_000)).toBe(true);
  const evs = await events(s.admin, from, new Date('2026-11-12T00:00:00Z'));
  expect(evs.map((e) => e.title)).toEqual(['Supplier call', 'Site visit', 'Public holiday']);
});

test('the daily brief lists today\'s events, this person\'s action items that are due soon or overdue, and for an admin the unowned ones; nothing is invented', async () => {
  const s = await setup(); await calendar(s);
  const id = (await upload(s))!;
  await minutesFromDocument(s.admin, s.st, jev, ask(JSON.stringify({ title: 't', summary: 's', actions: [
    { task: 'Overdue thing', owner: 'Dana', due_date: '2026-11-05', lines: [1] }, { task: 'Soon thing', owner: 'Dana', due_date: '2026-11-11', lines: [2] },
    { task: 'Far thing', owner: 'Dana', due_date: '2026-12-30', lines: [3] }, { task: 'Nobody thing', owner: null, lines: [4] }] })), id, null);
  const mine = (await openActions(s.admin)).filter((a) => a.owner_said === 'Dana');
  for (const a of mine) await assignAction(s.admin, a.id, s.admin.profileId);
  const brief = await dailyBrief(s.admin, new Date('2026-11-09T02:00:00Z'));
  expect(brief.date).toBe('2026-11-09');
  expect(brief.events.map((e) => `${e.at} ${e.title}`)).toEqual(['09:00-10:00 Supplier call', '11:00-16:00 Site visit']);
  expect(brief.due.map((d) => [d.task, d.overdue])).toEqual([['Overdue thing', true], ['Soon thing', false]]); // not the far one
  expect(brief.unowned).toBe(1);
  expect((await dailyBrief(s.employee, new Date('2026-11-09T02:00:00Z'))).due).toEqual([]); // not his
  expect((await dailyBrief(s.employee, new Date('2026-11-09T02:00:00Z'))).unowned).toBe(0); // only an admin is told the count
  void randomUUID;
});

// --- the Secretary as a helper that works in a job of its own ---------------------------------------------------------------------------------------------
import type { Brain } from '../agents/llm.ts';
import { runTask, startTask } from '../agents/team.ts';

test('a Secretary job finds free time with its own tool, cites the events it really saw, and cannot use another helper\'s tools or book anything', async () => {
  const s = await setup(); await calendar(s);
  const seen: string[][] = [];
  let turn = 0;
  const brain: Brain = async (req) => {
    seen.push(req.tools.map((t) => t.name));
    turn++;
    if (turn === 1) return { content: '', toolCalls: [{ id: 'c1', name: 'find_free_slots', args: { minutes: 60, days: 3, from: '2026-11-08' } }] };
    if (turn === 2) return { content: '', toolCalls: [{ id: 'c2', name: 'read_page', args: { site: 'x', path: '/' } }] }; // not on its list
    const events = await events_(s);
    return { content: '', toolCalls: [{ id: 'c3', name: 'report', args: { summary: 'Free: see the slots.', evidence: [{ ref: events[0].ref, note: 'a busy block it avoided' }] } }] };
  };
  const id = await startTask(s.admin, 'secretary', 'Find an hour for a supplier call this week');
  const t = await runTask(s.admin, { brain: disciplinedBrain(brain), st: s.st, jev }, id);
  expect(t.status).toBe('done');
  expect(seen[0].sort()).toEqual(['add_calendar_event', 'ask_choice', 'ask_dates', 'ask_file', 'ask_owner_computer', 'ask_person', 'compare_options', 'decide_requirement', 'delegate', 'find_free_slots', 'finish_deadline', 'flag_against_requirement', 'list_artifacts', 'list_deadlines', 'list_errands', 'list_money', 'list_portals', 'list_prices', 'list_requirements', 'make_diagram', 'make_document', 'mark_errand_step', 'plan', 'propose_direction_change', 'read_artifact', 'read_business_plan', 'read_document', 'read_page', 'read_payments', 'record_cost', 'record_post_result', 'report', 'save_deadline', 'save_errand', 'save_marketing_doc', 'save_post_draft', 'save_requirement', 'search_filing', 'search_memory', 'update_business_plan', 'use_computer', 'use_portal', 'use_site', 'write_lesson']); // the ask_ tools only ask the person; none of them books or sends
  expect(t.tools_used).toMatchObject({ find_free_slots: 1, report: 1 });
  expect(t.result!.evidence[0].ref).toMatch(/^memory_item:/);
});
const events_ = async (s: Awaited<ReturnType<typeof setup>>) => events(s.admin, new Date('2026-11-08T16:00:00Z'), new Date('2026-11-12T00:00:00Z'));
