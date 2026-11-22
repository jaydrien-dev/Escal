import { expect, test } from 'vitest';
import { setAllPaused } from '../agents/core.ts';
import { runTask, startTask, type TeamDeps } from '../agents/team.ts';
import type { Brain, ChatMsg, ModelTurn } from '../agents/llm.ts';
import { answerForm, openForms, declineForm } from '../chat/forms.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { ingest } from '../ingestion/ingest.ts';
import { runComputer, runComputerAgent, setComputerOn, type ComputerDeps } from '../portals/computer.ts';
import { requestStop } from '../portals/runner.ts';
import { portalService } from '../portals/service.ts';
import { inside, type Workspace, type WorkspaceMaker } from '../portals/workspace.ts';
import { setDailyLimit } from '../config/usage.ts';
import { jobCards, jobsView, stepLabel } from '../web/jobcards.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, disciplined, org } from './helpers.ts';

// The helpers' own computer (founder, 13 Nov 2026: "full computer"). Here the machine is a fake in memory and the "model" is a script, so what is tested is what the platform
// itself enforces: off until switched on, a preview, the pause and the ceiling, files in and out as documents with their source, a Stop, path safety, honest limits, nothing
// handed over except the documents named. The real machine is tested in portals-e2e.test.ts.
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call(_s: unknown, qs: Record<string, unknown>) { const q = qs.q as JevQuestion; return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: Object.keys((q as { criteria?: Record<string, string> }).criteria ?? { x: 1 })[0] } } } as never; } } } as never);
const json = (o: unknown) => JSON.stringify(o);
const C = { lang: 'en', path: '/' } as never;
interface Fake { maker: WorkspaceMaker; started: () => number; files: Map<string, Buffer>; ran: string[] }
function fake(): Fake {
  const files = new Map<string, Buffer>(), ran: string[] = [];
  let started = 0;
  const ws: Workspace = {
    run: async (cmd) => { ran.push(cmd); return { exit: 0, out: cmd.startsWith('echo ') ? cmd.slice(5) : 'ok' }; },
    write: async (p, d) => { files.set(inside(p), Buffer.from(d)); },
    read: async (p) => { const f = files.get(inside(p)); if (!f) throw new Error(`No such file: ${p}`); return f; },
    list: async () => [...files.keys()].map((k) => ({ name: k.split('/').pop()!, dir: false, size: files.get(k)!.length })),
    stop: async () => undefined, seconds: () => 2,
  };
  return { maker: { start: async () => { started++; return ws; } }, started: () => started, files, ran };
}
async function setup() { const db = await appDb(), { actor: a } = await org(db); return { db, a, st: storage() }; }
const call = (name: string, args: object): ModelTurn => ({ content: '', toolCalls: [{ id: `c-${name}-${Math.random().toString(36).slice(2, 7)}`, name, args: args as Record<string, unknown> }] });
const lastTool = (m: ChatMsg[]) => ([...m].reverse().find((x) => x.role === 'tool') as { content: string } | undefined)?.content ?? '';
function brain(replies: ((m: ChatMsg[]) => ModelTurn)[]): Brain { let n = 0; return async (req) => disciplined(replies[Math.min(n++, replies.length - 1)](req.messages), req.messages); }

test('off until an admin switches it on; the pause and the daily ceiling stop a job before any computer starts', async () => {
  const s = await setup(); const f = fake();
  const d: ComputerDeps = { workspace: f.maker, st: s.st, decide: async () => json({ action: 'done', answer: 'x' }) };
  await setComputerOn(s.a, false); // on by default while testing; an admin can switch it off
  await expect(runComputer(s.a, d, { goal: 'Sum the numbers', requestedBy: 'agent:admin' })).rejects.toThrow('switched off');
  await setComputerOn(s.a, true);
  await setAllPaused(s.a, true);
  await expect(runComputer(s.a, d, { goal: 'Sum the numbers', requestedBy: 'agent:admin' })).rejects.toThrow('paused');
  await setAllPaused(s.a, false);
  await setDailyLimit(s.a, 1);
  await s.a.dal.insert('portal_runs', { id: crypto.randomUUID(), kind: 'computer', goal: 'earlier', requested_by: 'agent:admin', status: 'done', model_calls: 5 });
  await expect(runComputer(s.a, d, { goal: 'Sum the numbers', requestedBy: 'agent:admin' })).rejects.toThrow('daily limit');
  expect(f.started()).toBe(0);
});

test('a job: documents named are handed in, the machine is told it has no logins, files it keeps come back as documents with their source, and everything is counted and audited', async () => {
  const s = await setup(); await setComputerOn(s.a, true);
  const f = fake();
  const doc = await ingest(s.a, s.st, { filename: 'sales.csv', bytes: Buffer.from('item,qty\nA,5\nB,9\n') });
  const prompts: string[] = [];
  let n = 0;
  const decide = async (sys: string, user: string): Promise<string> => {
    prompts.push(sys + user);
    const step = n++;
    if (step === 0) return json({ action: 'shell', cmd: 'echo 14' });
    if (step === 1) return json({ action: 'write', path: 'report.txt', text: 'Total quantity: 14\n' });
    if (step === 2) return json({ action: 'keep', path: 'report.txt' });
    return json({ action: 'done', answer: 'The total quantity is 14. Report kept.', note: 'total 14' });
  };
  const out = await runComputer(s.a, { workspace: f.maker, st: s.st, decide }, { goal: 'Total the quantity in the sales file and keep a report', requestedBy: 'agent:admin', files: [doc.id] });
  expect(out.status).toBe('done'); expect(out.answer).toContain('14');
  expect(f.files.get('/home/user/work/inputs/sales.csv')!.toString()).toContain('B,9'); // handed in
  expect(prompts.join('\n')).toContain('no logins'); expect(prompts.join('\n')).toContain('inputs/: sales.csv');
  expect(out.files).toHaveLength(1); expect(out.files[0].name).toBe('report.txt');
  const [stored] = await s.a.dal.find<{ filename: string }>('source_documents', { id: out.files[0].id });
  expect(stored.filename).toBe('report.txt');
  expect((await s.a.dal.find<{ source: string }>('audit_log', { action: 'computer.file_stored' }))[0].source).toBe(`portal_run:${out.runId}`);
  const [run] = await s.a.dal.find<{ kind: string; portal_id: string | null; model_calls: number; status: string; sandbox_seconds: number }>('portal_runs', { id: out.runId });
  expect(run.kind).toBe('computer'); expect(run.portal_id).toBeNull(); expect(run.model_calls).toBe(4); expect(run.status).toBe('done'); expect(Number(run.sandbox_seconds)).toBe(2);
  const fin = (await s.a.dal.find<{ after: { commands: number; files: number } }>('audit_log', { action: 'computer.run_finished' }))[0];
  expect(fin.after.commands).toBe(1); expect(fin.after.files).toBe(1);
  expect(f.ran).toEqual(['echo 14']);
  expect(f.files.size).toBe(2); // the input and the report: nothing else was put on the machine
  // the strip shows it as the Computer, in words
  const strip = jobCards(C, 'T', await (async () => { await s.a.dal.update('portal_runs', { thread_id: '11111111-1111-1111-1111-111111111111' }, { id: out.runId }); return jobsView(s.a, '11111111-1111-1111-1111-111111111111'); })());
  expect(strip).toContain('Computer'); expect(strip).toContain('report.txt');
  expect(stepLabel({ action: 'shell', result: 'exit 0' })).toBe('Ran a command'); expect(stepLabel({ action: 'keep', result: '' })).toBe('Kept a file for you');
  // a document that does not exist is refused before anything starts
  const started = f.started();
  await expect(runComputer(s.a, { workspace: f.maker, st: s.st, decide }, { goal: 'x', requestedBy: 'agent:admin', files: [crypto.randomUUID()] })).rejects.toThrow('does not exist');
  expect(f.started()).toBe(started);
});

test('the preview: declined means no computer is started; accepted runs; and a person can Stop a running job', async () => {
  const s = await setup(); await setComputerOn(s.a, true);
  const f = fake(); const thread = crypto.randomUUID();
  const d: ComputerDeps = { workspace: f.maker, st: s.st, preview: true, decide: async () => json({ action: 'done', answer: 'ok' }) };
  const no = runComputer(s.a, d, { goal: 'Convert the file', requestedBy: 'agent:admin', threadId: thread });
  let card; for (let i = 0; i < 100 && !card; i++) { [card] = await openForms(s.a, thread); await new Promise((ok) => setTimeout(ok, 30)); }
  expect(card!.spec.title).toBe('Use the computer?'); expect(card!.spec.preview?.lines.join(' ')).toMatch(/none of your logins/);
  await declineForm(s.a, card!.id);
  expect((await no).status).toBe('needs_person'); expect(f.started()).toBe(0);
  const yes = runComputer(s.a, d, { goal: 'Convert the file', requestedBy: 'agent:admin', threadId: thread });
  let c2; for (let i = 0; i < 100 && !c2; i++) { [c2] = await openForms(s.a, thread); await new Promise((ok) => setTimeout(ok, 30)); }
  await answerForm(s.a, c2!.id, {}, false);
  expect((await yes).status).toBe('done'); expect(f.started()).toBe(1);
  // Stop
  let calls = 0;
  const slow: ComputerDeps = { workspace: f.maker, st: s.st, decide: async () => { calls++; if (calls === 2) { const [r] = (await s.a.dal.find<{ id: string; status: string }>('portal_runs')).filter((x) => x.status === 'running'); await requestStop(s.a, r.id); } return json({ action: 'shell', cmd: `echo ${calls}` }); } };
  const stopped = await runComputer(s.a, slow, { goal: 'Keep going', requestedBy: 'agent:admin' });
  expect(stopped.status).toBe('stopped'); expect(calls).toBe(2);
});

test('limits the platform enforces: paths stay in the work folder, an invalid reply twice or the same step again and again ends the job, at most ten files are kept, and a failed command is reported as it is', async () => {
  expect(() => inside('../etc/passwd')).toThrow('no ".."'); expect(() => inside('/etc/passwd')).toThrow('under /home/user/work'); expect(inside('a/b.txt')).toBe('/home/user/work/a/b.txt'); expect(inside('/home/user/work/x')).toBe('/home/user/work/x');
  const f = fake(); const ws = await f.maker.start();
  expect((await runComputerAgent(ws, 'g', async () => 'not json at all', 10)).status).toBe('bad_reply');
  const loop = await runComputerAgent(ws, 'g', async () => json({ action: 'shell', cmd: 'echo same' }), 12);
  expect(loop.status).toBe('stuck'); expect(loop.steps.some((x) => x.result.startsWith('NOT done'))).toBe(true);
  let i = 0;
  const many = await runComputerAgent(ws, 'g', async () => { i++; return i <= 11 ? json({ action: 'write', path: `f${i}.txt`, text: 'x' }) : i <= 22 ? json({ action: 'keep', path: `f${i - 11}.txt` }) : json({ action: 'done', answer: 'd' }); }, 40);
  expect(many.keep).toHaveLength(10); expect(many.steps.some((x) => x.result.includes('At most 10'))).toBe(true);
  const bad = await runComputerAgent(ws, 'g', (() => { let k = 0; return async () => (k++ === 0 ? json({ action: 'read', path: '../secret' }) : json({ action: 'done', answer: 'could not' })); })(), 5);
  expect(bad.steps[0].result).toContain('Error: Use a path inside'); expect(bad.answer).toBe('could not');
});

test('a helper uses it: use_computer hands over documents by id, waits for the job, and reports with refs it can cite', async () => {
  const s = await setup(); await setComputerOn(s.a, true);
  const f = fake();
  const doc = await ingest(s.a, s.st, { filename: 'prices.csv', bytes: Buffer.from('item,price\nA,1\n') });
  let n = 0;
  const svc = portalService({ machine: { start: async () => { throw new Error('no browser here'); } }, st: s.st, workspace: f.maker, decide: async () => (n++ === 0 ? json({ action: 'write', path: 'out.txt', text: 'done' }) : n === 2 ? json({ action: 'keep', path: 'out.txt' }) : json({ action: 'done', answer: 'Made out.txt.' })) });
  const b = brain([
    () => call('plan', { steps: ['use the computer'] }),
    () => call('use_computer', { goal: 'Make out.txt from the prices', files: [doc.id, 'not-an-id'] }),
    (m) => { const ref = /\[source_document:([0-9a-f-]+)\] out\.txt/.exec(lastTool(m))?.[1] ?? 'none'; return call('report', { summary: lastTool(m), steps: [{ n: 1, outcome: 'found', refs: [`source_document:${ref}`] }], evidence: [{ ref: `source_document:${ref}`, note: 'made on the computer' }] }); },
  ]);
  const id = await startTask(s.a, 'admin', 'Make out.txt', { threadId: crypto.randomUUID() });
  const t = await runTask(s.a, { brain: b, st: s.st, jev, portals: svc } as TeamDeps, id);
  expect(t.status).toBe('done'); expect(t.result?.summary).toContain('The job on the computer is done'); expect(t.result?.summary).toContain('out.txt');
  expect(f.files.has('/home/user/work/inputs/prices.csv')).toBe(true); // the valid id was handed over; the invalid one was ignored
  expect((t.result?.evidence ?? []).some((e) => e.ref.startsWith('source_document:'))).toBe(true);
});

test('Settings shows the computer switch with its warning (off by default), and an admin turns it on and off; the flag is audited', async () => {
  const { portalsPage, portalsView } = await import('../web/portals.ts');
  const s = await setup();
  await setComputerOn(s.a, false); // on by default while testing
  const off = portalsPage(C, await portalsView(s.a));
  expect(off).toContain('Computer for helpers'); expect(off).toContain('/settings/computer/switch'); expect(off).toContain('another company');
  await setComputerOn(s.a, true);
  expect(portalsPage(C, await portalsView(s.a))).toContain('The computer for helpers is on.');
  await setComputerOn(s.a, false);
  expect((await s.a.dal.find('audit_log', { action: 'flag.set' })).length).toBe(3);
});

test('mid-run "Do it": the helper asks with exactly what it will do; only a yes lets it go on, and with nobody to ask it is a no', async () => {
  const f = fake(); const ws = await f.maker.start();
  const script = () => { let k = 0; return async () => (k++ === 0 ? json({ action: 'confirm', what: 'Submit the form on example.test' }) : json({ action: 'done', answer: 'ok' })); };
  const asked: string[] = [];
  const yes = await runComputerAgent(ws, 'g', script(), 5, { confirm: async (w) => { asked.push(w); return true; } });
  expect(asked).toEqual(['Submit the form on example.test']); expect(yes.steps[0].result).toMatch(/^Approved/);
  expect((await runComputerAgent(ws, 'g', script(), 5, { confirm: async () => false })).steps[0].result).toMatch(/^NOT approved/);
  expect((await runComputerAgent(ws, 'g', script(), 5)).steps[0].result).toMatch(/^NOT approved/);
});
