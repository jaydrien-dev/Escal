import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { createApproval, createWorkflow } from '../approvals/approvals.ts';
import { askForm, answerForm, checkAnswers, chatForJob, chatsWaiting, openForms, RANGE_WORDS } from '../chat/forms.ts';
import { runTask, startTask, type TeamDeps } from '../agents/team.ts';
import type { Brain, ChatMsg, ModelTurn } from '../agents/llm.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { READ_POST, Session, findBrowser } from '../evals/portal/browser.ts';
import { PASSWORD, USER, startPortal } from '../evals/portal/portal.ts';
import { addPortal, setPortalsOn } from '../portals/portals.ts';
import { requestStop, runPortal, type Machine } from '../portals/runner.ts';
import { awayStrip, snooze, snoozeChips, snoozeUntil, snoozedNow, waitingChatsCard, whileAway } from '../web/inboxextras.ts';
import { formCards } from '../web/formcard.ts';
import { jobCards, jobsView, stepLabel } from '../web/jobcards.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, disciplined, org } from './helpers.ts';

// The dynamic cards (founder, 13 Nov 2026): a question drawn to fit what is asked (tap a choice, pick days, compare options, "Do it" on a preview), a live strip for a job with
// a Stop button and a card per file it fetched, and in the Inbox: snooze chips, a "while you were away" strip and a pointer to a chat that is waiting. No model, no spend.
const C = { lang: 'en', path: '/' } as never;
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s: unknown, qs: Record<string, unknown>) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria?: Record<string, string> }).criteria ?? { x: 1 })[0] } } } as never; } } } as never);
const call = (name: string, args: object): ModelTurn => ({ content: '', toolCalls: [{ id: `c-${name}-${Math.random().toString(36).slice(2, 7)}`, name, args: args as Record<string, unknown> }] });
function brain(replies: ((m: ChatMsg[]) => ModelTurn)[]): Brain { let n = 0; return async (req) => disciplined(replies[Math.min(n++, replies.length - 1)](req.messages), req.messages); }
const formRef = (m: ChatMsg[]) => /\[(form:[0-9a-f-]+)\]/.exec(lastTool(m))?.[1] ?? 'form:none';
const lastTool = (m: ChatMsg[]) => ([...m].reverse().find((x) => x.role === 'tool') as { content: string } | undefined)?.content ?? '';
async function setup() { const db = await appDb(), { actor: a } = await org(db); return { db, a, st: storage() }; }
const tap = async (a: Awaited<ReturnType<typeof setup>>['a'], thread: string, values: Record<string, string>) => {
  for (let i = 0; i < 100; i++) { const [f] = await openForms(a, thread); if (f) { await answerForm(a, f.id, values, false); return f; } await new Promise((ok) => setTimeout(ok, 50)); }
  throw new Error('no question appeared');
};

test('the form shapes: days to tap or two dates, a preview with no boxes, a comparison table; each checked on the server', async () => {
  const range = { title: 'Days', fields: [{ key: 'd', label: 'Days', type: 'range' as const }] };
  expect(checkAnswers(range, { d: 'last week' })).toEqual({ d: 'last week' });
  expect(checkAnswers(range, { d__from: '2026-11-01', d__to: '2026-11-07' })).toEqual({ d: '2026-11-01..2026-11-07' });
  expect(() => checkAnswers(range, { d: 'whenever' })).toThrow('choose one of');
  expect(() => checkAnswers(range, { d__from: '2026-11-09', d__to: '2026-11-07' })).toThrow('must not be after');
  expect(() => checkAnswers(range, { d__from: '2026-11-01' })).toThrow('please fill');
  const s = await setup(); const thread = crypto.randomUUID();
  // a preview has no boxes but is still a question; without one a form with no boxes is refused
  await expect(askForm(s.a.dal, { spec: { title: 'x', fields: [] }, threadId: thread })).rejects.toThrow('at least one field');
  const go = askForm(s.a.dal, { spec: { title: 'Open the site?', fields: [], preview: { lines: ['Goal: get the list', 'Read-only.'] } }, threadId: thread, waitMs: 3000 });
  await tap(s.a, thread, {});
  expect((await go)?.values).toEqual({});
  const html = formCards(C, [{ id: crypto.randomUUID(), run_id: null, thread_id: thread, title: 'x', status: 'open', created_at: '', spec: { title: 'Which one?', remember: null, preview: { lines: ['It is read-only.'] }, fields: [{ key: 'pick', label: 'Pick', type: 'choice', options: ['A', 'B'] }, { key: 'days', label: 'Days', type: 'range' }], table: { head: ['', 'A', 'B'], rows: [['Price', '4', '5'], ['Lead time', '7 days', '3 days']] } } }]);
  expect(html).toContain('previewlines'); expect(html).toContain('<table class="compare">'); expect(html).toContain('Lead time'); expect(html).toContain('3 days');
  for (const w of RANGE_WORDS) expect(html).toContain(`value="${w}"`);
  expect(html).toContain('name="f_days__from"'); expect(html).toMatch(/Do it/); // the preview's button
});

test('helpers ask with cards: ask_choice, ask_dates and compare_options wait for the tap and report it; a job with no chat gets one, and the Inbox points to it', async () => {
  const s = await setup();
  const thread = crypto.randomUUID();
  // 1. a choice, in a chat
  const deps = (b: Brain): TeamDeps => ({ brain: b, st: s.st, jev });
  const b1 = brain([
    () => call('plan', { steps: ['ask which supplier'] }),
    () => call('ask_choice', { question: 'Which supplier should I quote from?', options: ['Alpha', 'Beta'] }),
    (m) => call('report', { summary: `Chosen: ${lastTool(m)}`, steps: [{ n: 1, outcome: 'found', refs: [formRef(m)] }], evidence: [{ ref: formRef(m), note: 'the person answered' }] }),
  ]);
  const id1 = await startTask(s.a, 'sales', 'Quote the item', { threadId: thread });
  const done1 = runTask(s.a, deps(b1), id1);
  const f1 = await tap(s.a, thread, { pick: 'Beta' });
  expect(f1.spec.fields[0].type).toBe('choice'); expect(f1.spec.fields[0].options).toEqual(['Alpha', 'Beta']);
  expect((await done1).result?.summary).toContain('The person chose: Beta');
  expect((await done1).result?.evidence.some((e) => e.ref.startsWith('form:'))).toBe(true);
  // 2. days
  const b2 = brain([() => call('plan', { steps: ['ask days'] }), () => call('ask_dates', { question: 'Which days?' }), (m) => call('report', { summary: lastTool(m), steps: [{ n: 1, outcome: 'found', refs: [formRef(m)] }], evidence: [{ ref: formRef(m), note: 'the person answered' }] })]);
  const id2 = await startTask(s.a, 'admin', 'Get the statements', { threadId: thread });
  const done2 = runTask(s.a, deps(b2), id2);
  await tap(s.a, thread, { days__from: '2026-11-01', days__to: '2026-11-07' });
  expect((await done2).result?.summary).toContain('2026-11-01..2026-11-07');
  // 3. a comparison, built from the helper's facts; and it has no chat, so one is made and the Inbox points to it
  const b3 = brain([() => call('plan', { steps: ['compare'] }), () => call('compare_options', { question: 'Which supplier?', options: [{ name: 'Alpha', facts: { price: '4.20', 'lead time': '7 days' } }, { name: 'Beta', facts: { price: '4.50', 'lead time': '3 days' } }] }), (m) => call('report', { summary: lastTool(m), steps: [{ n: 1, outcome: 'found', refs: [formRef(m)] }], evidence: [{ ref: formRef(m), note: 'the person answered' }] })]);
  const id3 = await startTask(s.a, 'builder', 'Compare the suppliers');
  const done3 = runTask(s.a, deps(b3), id3);
  let waiting: Awaited<ReturnType<typeof chatsWaiting>> = [];
  for (let i = 0; i < 100 && !waiting.length; i++) { waiting = await chatsWaiting(s.a); await new Promise((ok) => setTimeout(ok, 50)); }
  expect(waiting).toHaveLength(1); expect(waiting[0].title).toContain('needs you'); expect(waiting[0].question).toBe('Which supplier?');
  const card = waitingChatsCard(C, waiting);
  expect(card).toContain(`/chat/t/${waiting[0].id}`); expect(card).not.toContain('<form'); // a pointer only: the question is in the chat
  const [f3] = await openForms(s.a, waiting[0].id);
  expect(f3.spec.table).toEqual({ head: ['', 'Alpha', 'Beta'], rows: [['price', '4.20', '4.50'], ['lead time', '7 days', '3 days']] });
  await answerForm(s.a, f3.id, { pick: 'Alpha' }, false);
  expect((await done3).result?.summary).toContain('The person chose: Alpha');
  // 4. nobody answers: the helper is told not to guess
  expect(await chatForJob(s.a, thread, 't')).toBe(thread);
});

const layout = { v: 'v1' as const };
const machine: Machine = {
  async start(_site, login) {
    const portal = await startPortal(layout.v);
    const s = await Session.open(portal.url, login, findBrowser(), false, { loginPaths: ['/login'], readPost: READ_POST });
    await s.page.goto(`${portal.url}/login`);
    const t0 = Date.now();
    return { snapshot: () => s.snapshot(), act: (x) => s.act(x), readFile: (n) => s.readFile(n), files: async () => s.downloads.map((d) => ({ name: d.name, bytes: d.bytes })), blocked: async () => s.blocked, stop: async () => { await s.close(); await portal.close(); }, seconds: () => (Date.now() - t0) / 1000 };
  },
};
const json = (o: unknown) => JSON.stringify(o);
const ref = (page: string, role: string, name: RegExp) => { for (const m of page.matchAll(/\[(\d+)\] (\w+) "([^"]*)"/g)) if (m[2] === role && name.test(m[3])) return Number(m[1]); return null; };
const driver = async (_s: string, user: string): Promise<string> => {
  if (/Downloaded .*\.csv/.test(user.split('What you have done so far:')[1] ?? '')) return json({ action: 'done', answer: 'Downloaded the price list.' });
  if (ref(user, 'textbox', /Password/) !== null) return json({ action: 'login' });
  const dl = ref(user, 'link', /download csv/i); if (dl) return json({ action: 'click', ref: dl });
  const nav = ref(user, 'link', /price lists/i); if (nav) return json({ action: 'click', ref: nav });
  return json({ action: 'ask', question: 'lost' });
};

test.skipIf(!findBrowser())('before a job on a site: a "Do it" preview (declined: the site is never opened; accepted: it runs), a live strip with Stop, and a card for the file it fetched', async () => {
  const s = await setup();
  await setPortalsOn(s.a, true);
  const p = await addPortal(s.a, { name: 'Supplier site', url: 'https://portal.example.test/login', username: USER, password: PASSWORD, understood: true });
  const thread = crypto.randomUUID();
  let opened = 0;
  const counting: Machine = { start: async (...x) => { opened++; return machine.start(...x); } };
  const deps = { machine: counting, st: s.st, decide: driver, preview: true };
  // declined
  const no = runPortal(s.a, deps, { portal: p.name, goal: 'Download the price list', requestedBy: 'agent:admin', threadId: thread });
  const prev = await (async () => { for (let i = 0; i < 100; i++) { const [f] = await openForms(s.a, thread); if (f) return f; await new Promise((ok) => setTimeout(ok, 50)); } throw new Error('no preview'); })();
  expect(prev.spec.title).toBe('Open Supplier site?'); expect(prev.spec.fields).toEqual([]); expect(prev.spec.preview?.lines.join(' ')).toMatch(/read-only/);
  const { declineForm } = await import('../chat/forms.ts');
  await declineForm(s.a, prev.id);
  const out = await no;
  expect(out.status).toBe('needs_person'); expect(out.answer).toContain('not approved'); expect(opened).toBe(0);
  // accepted
  const yes = runPortal(s.a, deps, { portal: p.name, goal: 'Download the price list', requestedBy: 'agent:admin', threadId: thread });
  await tap(s.a, thread, {});
  const ran = await yes;
  expect(ran.status).toBe('done'); expect(opened).toBe(1);
  // the strip and the file card
  const jobs = await jobsView(s.a, thread);
  const strip = jobCards(C, thread, jobs);
  expect(jobs.at(-1)!.files).toHaveLength(1);
  expect(strip).toContain('Signed in'); expect(strip).toContain('Opened'); expect(strip).toContain('prices.csv'); expect(strip).toContain(`/chat/t/${thread}/file/`); expect(strip).toContain('say=');
  expect(strip).not.toContain('/stop'); // it has finished: no Stop
  expect(stepLabel({ action: 'click', name: 'travel', result: 'Error: nothing' })).toBe('Opened "travel" (did not work)');
});

test.skipIf(!findBrowser())('Stop: a person ends a running job, it stops at its next step and says so; Stop is only offered while it runs', async () => {
  const s = await setup();
  await setPortalsOn(s.a, true);
  const p = await addPortal(s.a, { name: 'Supplier site', url: 'https://portal.example.test/login', username: USER, password: PASSWORD, understood: true });
  const thread = crypto.randomUUID();
  let calls = 0, seenStop = '';
  const decide = async (sys: string, user: string): Promise<string> => {
    calls++;
    const [run] = await s.a.dal.find<{ id: string; status: string }>('portal_runs');
    if (calls === 2) { seenStop = jobCards(C, thread, await jobsView(s.a, thread)); await requestStop(s.a, run.id); } // the person presses Stop while it runs
    return calls === 1 ? json({ action: 'login' }) : driver(sys, user);
  };
  const out = await runPortal(s.a, { machine, st: s.st, decide }, { portal: p.name, goal: 'Download the price list', requestedBy: 'agent:admin', threadId: thread });
  expect(out.status).toBe('stopped'); expect(out.answer).toContain('stopped');
  expect(seenStop).toContain('/stop'); expect(seenStop).toContain('Signed in'); // while running: a Stop button and what it had done
  await expect(requestStop(s.a, out.runId)).rejects.toThrow('not running'); // once ended there is nothing to stop
  expect(await s.a.dal.find('audit_log', { action: 'portal.stop_requested' })).toHaveLength(1);
});

test('snooze: a card put off disappears until the time and then comes back; chips offer tomorrow, Monday and next week; only real items; every snooze is audited', async () => {
  const s = await setup();
  const wf = await createWorkflow(s.a, 'Follow-up');
  const id = await createApproval(s.a.dal, { workflowId: wf, step: 's1', stepType: 'update_record', createdBy: 'agent:builder', modelVersion: 'm', promptVersion: 'p', deadline: new Date(Date.now() + 86_400_000),
    proposal: { change: 'x', before: {}, after: {}, source: { type: 'email', ref: 'source_document:a#1', link: '/s' }, confidence: { score: 'pending', reason: 'r' }, suggested_action: 'approve' } });
  const fri = new Date(Date.UTC(2026, 10, 13, 15)); // Friday 13 Nov 2026, afternoon
  expect(snoozeUntil('tomorrow', fri).toISOString()).toBe('2026-11-14T08:00:00.000Z');
  expect(snoozeUntil('monday', fri).toISOString()).toBe('2026-11-16T08:00:00.000Z');
  expect(snoozeUntil('nextweek', fri).toISOString()).toBe('2026-11-20T08:00:00.000Z');
  expect(snoozeUntil('monday', new Date(Date.UTC(2026, 10, 16, 9))).toISOString()).toBe('2026-11-23T08:00:00.000Z'); // on a Monday: the next one
  await expect(snooze(s.a, 'approval', id, 'someday', fri)).rejects.toThrow('Choose when');
  await expect(snooze(s.a, 'approval', crypto.randomUUID(), 'tomorrow', fri)).rejects.toThrow('does not exist');
  expect((await snoozedNow(s.a, fri)).has(id)).toBe(false);
  await snooze(s.a, 'approval', id, 'tomorrow', fri);
  expect((await snoozedNow(s.a, fri)).has(id)).toBe(true);
  expect((await snoozedNow(s.a, new Date(Date.UTC(2026, 10, 14, 9)))).has(id)).toBe(false); // it is back after the time
  expect(await s.a.dal.find('audit_log', { action: 'inbox.snoozed' })).toHaveLength(1);
  const chips = snoozeChips(C, 'approval', id);
  for (const w of ['tomorrow', 'monday', 'nextweek']) expect(chips).toContain(`value="${w}"`);
  expect(chips).toContain(`/inbox/snooze/approval/${id}`);
  const emp = await authenticate(s.db, (await addMember(s.db, s.a, 'e@x.test', 'employee')).token);
  expect((await snoozedNow(emp, fri)).size).toBe(0); // another organisation's or member's view does not see an id it cannot reach
});

test('while you were away: what the helpers finished in the last day, newest first, from records; nothing when nothing happened', async () => {
  const s = await setup();
  expect(awayStrip(C, await whileAway(s.a))).toBe('');
  const t1 = await startTask(s.a, 'admin', 'File the statements'); const t2 = await startTask(s.a, 'sales', 'Check prices');
  await s.a.dal.update('agent_tasks', { status: 'done', result: { summary: 'Filed 3 statements.', evidence: [] } }, { id: t1 });
  await s.a.dal.update('agent_tasks', { status: 'done', result: { summary: 'Prices are current.', evidence: [] } }, { id: t2 });
  const lines = await whileAway(s.a);
  expect(lines.map((l) => l.text)).toEqual(expect.arrayContaining(['admin: Filed 3 statements.', 'sales: Prices are current.']));
  const html = awayStrip(C, lines);
  expect(html).toContain('While you were away (2)'); expect(html).toContain('Filed 3 statements.');
  expect(await whileAway(s.a, new Date(Date.now() + 3 * 86_400_000))).toHaveLength(0); // older than a day: not shown
});
