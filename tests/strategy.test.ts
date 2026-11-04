import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { AgentPausedError, listOutputs, setAgentPaused } from '../agents/core.ts';
import { runResearch, startResearch } from '../agents/research.ts';
import { setMarginThreshold } from '../agents/sales.ts';
import type { Writer } from '../agents/writer.ts';
import { approve, createWorkflow, reject } from '../approvals/approvals.ts';
import { setFlag } from '../config/flags.ts';
import {
  activateNode, analyse, applyNodeEdit, attachEvidence, brainstorm, chat, editNode, firstRun, proposeNode, runNode,
  setNodePaused, setPriceMoveThreshold, settleRecommendation, startIdeaIntake, workspace, type NodeStatus,
} from '../strategy/strategy.ts';
import { createDraft, requestWorkflowActivation, sandboxRun } from '../workflows/engine.ts';
import { addMember, appDb, org } from './helpers.ts';

function writerStub(reply: string): Writer & { inputs: string[] } {
  const inputs: string[] = [];
  return { model: 'claude-sonnet-5-5', promptVersion: 'test-s1', inputs, async write(_i, input) { inputs.push(input); return reply; } };
}

async function setup() {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const e = await addMember(db, admin, 'e@x.test', 'employee');
  return { db, admin, emp: await authenticate(db, e.token), tokenOf: e.token };
}
type S = Awaited<ReturnType<typeof setup>>;

const DEF = {
  name: 'Check prices', summary: 'Read a price and ask for a check.', trigger: { type: 'price_change', label: 'A supplier changes a price' },
  steps: [{ id: 's1', type: 'extract', label: 'Read the new price' }, { id: 's2', type: 'request_approval', label: 'Check it with you' }],
};
const liveWorkflow = async (s: S) => {
  const id = await createWorkflow(s.admin, 'Price check');
  const r = await createDraft(s.admin.dal, id, DEF, 'agent:builder');
  if (!r.ok) throw new Error(r.problems.join(' '));
  await sandboxRun(s.admin.dal, r.versionId!);
  await approve(s.admin, await requestWorkflowActivation(s.admin, r.versionId!));
  return id;
};
const addNode = async (s: S, status: NodeStatus, over: object = {}) => {
  const id = randomUUID();
  await s.admin.dal.insert('strategy_nodes', { id, kind: 'workflow', origin: 'brainstorm', label: `Node ${status}`, status, ...over });
  return id;
};
// A price that moved, and a quote built on it.
async function priceMove(s: S, from: number, to: number, margin = 0.05) {
  const cp = randomUUID(), price = randomUUID(), client = randomUUID();
  await s.admin.dal.insert('counterparties', { id: cp, type: 'supplier', name: 'Supplier One' });
  await s.admin.dal.insert('counterparties', { id: client, type: 'client', name: 'Client One' });
  await s.admin.dal.insert('prices', { id: price, counterparty_id: cp, item: 'WIDGET', value: to, currency: 'USD', unit: 'unit', source_reference: 'seed#1' });
  const change = randomUUID(), quote = randomUUID();
  await s.admin.dal.insert('price_changes', { id: change, price_id: price, previous_value: from, new_value: to, detected_at: new Date(), source: 'seed#2' });
  await s.admin.dal.insert('quotes', { id: quote, client_id: client, items: [{ price_id: price }], margin });
  return { price, change, quote };
}
const count = async (s: S, t: string) => (await s.admin.dal.find(t)).length;

test('strategy output is an approval item only: nothing live changes', async () => {
  const s = await setup();
  const m = await priceMove(s, 10, 11);
  await setMarginThreshold(s.admin, 0.1);
  await expect(analyse(s.admin)).rejects.toThrow('an admin must say');
  await expect(setPriceMoveThreshold(s.emp, 0.08)).rejects.toThrow('admin only');
  await expect(setPriceMoveThreshold(s.admin, 0)).rejects.toThrow('above 0');
  await setPriceMoveThreshold(s.admin, 0.08);
  const before = { versions: await count(s, 'workflow_versions'), quotes: await s.admin.dal.find('quotes'), prices: await s.admin.dal.find('prices'), nodes: await count(s, 'strategy_nodes') };

  const r = await analyse(s.admin);
  expect(r.recommendations).toHaveLength(2); // the 10% price move and the quote below the 10% threshold
  expect(r.recommendations[0].text).toMatch(/moved up 10\.0%.*1 quote\(s\) use this price/);
  for (const rec of r.recommendations) {
    const [ap] = await s.admin.dal.find<{ status: string; created_by: string; step_type: string }>('approvals', { id: rec.approvalId });
    expect(ap).toMatchObject({ status: 'pending', created_by: 'agent:strategy', step_type: 'request_approval' });
  }
  const outs = (await listOutputs(s.admin, 'strategy')) as { approval_id: string | null }[];
  expect(outs).toHaveLength(2);
  expect(outs.every((o) => o.approval_id)).toBe(true);
  // Nothing else moved.
  expect(await count(s, 'workflow_versions')).toBe(before.versions);
  expect(await s.admin.dal.find('quotes')).toEqual(before.quotes);
  expect(await s.admin.dal.find('prices')).toEqual(before.prices);
  expect(await count(s, 'strategy_nodes')).toBe(before.nodes);
  expect(r.report.quotes.byStatus).toEqual({ draft: 1 });
  expect(m.quote).toBeTruthy();

  // Asking again raises nothing new; a smaller move than asked for is only reported.
  expect((await analyse(s.admin)).recommendations).toHaveLength(0);
  const s2 = await setup();
  await setPriceMoveThreshold(s2.admin, 0.08);
  await priceMove(s2, 10, 10.2);
  const small = await analyse(s2.admin);
  expect(small.recommendations).toHaveLength(0);
  expect(small.report.priceMoves).toHaveLength(1);

  // The folder has no way to send or touch a connector.
  for (const f of readdirSync('strategy').filter((x) => x.endsWith('.ts'))) {
    const src = readFileSync(`strategy/${f}`, 'utf8');
    expect(src.split('\n').filter((l) => l.startsWith('import')).join()).not.toMatch(/integrations|sender/i);
    expect(src).not.toMatch(/markOutputSent|fetch\(/);
  }
});

test('only an Active node runs', async () => {
  const s = await setup();
  const wf = await liveWorkflow(s);
  for (const status of ['idea', 'researched', 'proposed', 'approved', 'paused'] as const) {
    const id = await addNode(s, status, { workflow_id: wf });
    await expect(runNode(s.admin, id, { type: 'price_change' })).rejects.toThrow(`is ${status}, so it does not run`);
  }
  expect(await count(s, 'runs')).toBe(1); // only the sandbox run from activating the workflow
  const active = await addNode(s, 'active', { workflow_id: wf });
  const r = await runNode(s.admin, active, { type: 'price_change' }, { extract: async () => ({ output: 'x' }) });
  expect(r.status).toBe('waiting_approval');
});

test('go or no-go: evidence, a card, a decision, then an admin turns it on', async () => {
  const s = await setup();
  const n = await addNode(s, 'idea');
  await expect(proposeNode(s.admin, n, 'why not')).rejects.toThrow('researched');
  await attachEvidence(s.emp, n, { ref: 'source_document:interview#line 3', note: 'two suppliers asked for it' });
  expect((await workspace(s.admin)).nodes[0].status).toBe('researched');
  const p = await proposeNode(s.emp, n, 'Two suppliers asked.');
  expect((await workspace(s.admin)).nodes[0].status).toBe('proposed');
  await expect(settleRecommendation(s.admin, p.id)).rejects.toThrow('not been decided');
  await expect(activateNode(s.admin, n)).rejects.toThrow('approved before');
  await approve(s.admin, p.approvalId);
  expect(await settleRecommendation(s.admin, p.id)).toBe('approved');
  expect((await workspace(s.admin)).nodes[0].status).toBe('approved');
  await expect(activateNode(s.emp, n)).rejects.toThrow('admin only');
  await activateNode(s.admin, n);
  expect((await workspace(s.admin)).nodes[0]).toMatchObject({ status: 'active', runs: true });
  await expect(setNodePaused(s.emp, n, true)).rejects.toThrow('admin only');
  await setNodePaused(s.admin, n, true);
  expect((await workspace(s.admin)).nodes[0].status).toBe('paused');

  // A no goes back to Researched.
  const m = await addNode(s, 'researched', { evidence: [{ ref: 'source_document:a#1', note: 'n' }] });
  const q = await proposeNode(s.admin, m, 'Maybe.');
  await reject(s.admin, q.approvalId, 'not now');
  expect(await settleRecommendation(s.admin, q.id)).toBe('rejected');
  expect((await workspace(s.admin)).nodes.find((x) => x.id === m)!.status).toBe('researched');

  // A workflow node cannot be turned on before its workflow is.
  const w = await addNode(s, 'approved', { workflow_id: await createWorkflow(s.admin, 'Unbuilt') });
  await expect(activateNode(s.admin, w)).rejects.toThrow('normal builder path');
});

test('an edit to a node is a draft until its card is approved', async () => {
  const s = await setup();
  const a = await addNode(s, 'active', { label: 'Old name' });
  const b = await addNode(s, 'idea', { label: 'Other' });
  await expect(editNode(s.emp, a, { links: ['nope'] })).rejects.toThrow('another node');
  const ap = await editNode(s.emp, a, { label: 'New name', links: [b] });
  expect((await workspace(s.admin)).nodes.find((x) => x.id === a)).toMatchObject({ label: 'Old name', links: [], status: 'active' });
  await expect(editNode(s.emp, a, { label: 'Again' })).rejects.toThrow('already has a change');
  await expect(applyNodeEdit(s.emp, a)).rejects.toThrow('not been decided');
  await approve(s.admin, ap);
  await applyNodeEdit(s.emp, a);
  expect((await workspace(s.admin)).nodes.find((x) => x.id === a)).toMatchObject({ label: 'New name', links: [b], draft: null });
  const ap2 = await editNode(s.emp, a, { label: 'Rejected name' });
  await reject(s.admin, ap2);
  await applyNodeEdit(s.emp, a);
  expect((await workspace(s.admin)).nodes.find((x) => x.id === a)!.label).toBe('New name');
});

test('the session resumes with the same chat and diagram after a reload', async () => {
  const s = await setup();
  await setMarginThreshold(s.admin, 0.1);
  await priceMove(s, 10, 12);
  await createWorkflow(s.admin, 'Reorder check');
  await firstRun(s.emp, 'We buy items from suppliers and quote clients.');
  await expect(firstRun(s.emp, 'again')).rejects.toThrow('already set up');
  await chat(s.emp, 'What should we look at first?', writerStub('Look at the supplier whose price moved.'));
  await brainstorm(s.emp, 'new revenue', writerStub('Offer bulk pricing | none'));
  const jobId = await startResearch(s.emp, 'bulk pricing');
  const first = await workspace(s.emp);

  // "Reload": a brand-new session, a different person.
  const again = await workspace(await authenticate(s.db, s.tokenOf));
  const admin2 = await workspace(s.admin);
  expect(again).toEqual(first);
  expect(admin2).toEqual(first);
  expect(first.messages.map((m) => m.role)).toEqual(['user', 'agent', 'user', 'agent', 'agent', 'agent']);
  expect(first.nodes.filter((n) => n.kind === 'department')).toHaveLength(8);
  expect(first.nodes.some((n) => n.label === 'Reorder check' && n.status === 'idea')).toBe(true);
  expect(first.research).toMatchObject([{ id: jobId, status: 'queued' }]);
});

test('background research posts a summary to the chat and attaches evidence', async () => {
  const s = await setup();
  const n = await addNode(s, 'idea');
  const job = await startResearch(s.emp, 'supplier terms', n);
  const before = (await workspace(s.admin)).messages.length;
  await runResearch(s.admin, job, async (topic) => ({ summary: `Found two public notes on ${topic}.`, evidence: [{ ref: 'https://example.test/notes', note: 'public notes' }] }));
  const w = await workspace(s.admin);
  expect(w.research[0]).toMatchObject({ status: 'done', summary: 'Found two public notes on supplier terms.' });
  expect(w.messages).toHaveLength(before + 1);
  expect(w.messages.at(-1)).toMatchObject({ role: 'agent', node_id: n });
  expect(w.messages.at(-1)!.content).toMatch(/Found two public notes on supplier terms\./);
  expect(w.nodes[0]).toMatchObject({ status: 'researched', evidence: [{ ref: 'https://example.test/notes' }] });
  await expect(runResearch(s.admin, job, async () => ({ summary: 'x', evidence: [] }))).rejects.toThrow('no queued research');

  // Research with no source for its evidence fails out loud and attaches nothing.
  const m = await addNode(s, 'idea', { label: 'Other' });
  const bad = await startResearch(s.admin, 'unsourced', m);
  await runResearch(s.admin, bad, async () => ({ summary: 'Looks good', evidence: [{ ref: '', note: 'trust me' }] }));
  const w2 = await workspace(s.admin);
  expect(w2.research.find((r) => r.id === bad)).toMatchObject({ status: 'failed' });
  expect(w2.messages.at(-1)!.content).toMatch(/did not finish.*without a source/);
  expect(w2.nodes.find((x) => x.id === m)).toMatchObject({ status: 'idea', evidence: [] });
});

test('a brainstorm idea shows the Unverified label until evidence is attached', async () => {
  const s = await setup();
  const m = await priceMove(s, 10, 12);
  const w = writerStub(`Offer bulk pricing | price_change:${m.change}\nStart a returns desk | quote:not-offered\n\nstray line without a record`);
  const ideas = await brainstorm(s.emp, 'new revenue', w);
  expect(w.inputs[0]).toContain(`price_change:${m.change}`); // grounded in this tenant's records
  expect(ideas.map((i) => i.grounding)).toEqual([[`price_change:${m.change}`], [], []]); // a record the writer was not given is dropped
  const ws = await workspace(s.emp);
  expect(ws.messages.every((x) => x.label === 'unverified' && x.content.startsWith('Unverified idea:'))).toBe(true);
  expect(ws.nodes.every((n) => n.status === 'idea' && n.label_tag === 'Unverified' && !n.runs)).toBe(true);
  expect((await listOutputs(s.emp, 'strategy')) as unknown[]).toHaveLength(1);

  await attachEvidence(s.emp, ideas[0].nodeId, { ref: 'source_document:interview#line 2', note: 'a client asked' });
  const after = (await workspace(s.emp)).nodes.find((n) => n.id === ideas[0].nodeId)!;
  expect(after).toMatchObject({ status: 'researched', label_tag: null });
  await expect(attachEvidence(s.emp, ideas[1].nodeId, { ref: ' ', note: 'x' })).rejects.toThrow('needs a source');
});

test('idea-to-business intake is unreachable with its flag OFF', async () => {
  const s = await setup();
  await expect(startIdeaIntake(s.admin, 'A new idea')).rejects.toThrow('switched off');
  expect(await count(s, 'strategy_nodes')).toBe(0);
  expect(await count(s, 'research_jobs')).toBe(0);
  expect(await count(s, 'chat_messages')).toBe(0);

  await setFlag(s.admin.dal, 'idea_to_business_intake', true, s.admin.profileId);
  const r = await startIdeaIntake(s.admin, 'A new idea');
  const w = await workspace(s.admin);
  expect(w.nodes).toMatchObject([{ id: r.nodeId, origin: 'intake', status: 'idea', label_tag: 'Unverified' }]); // nothing is built
  expect(w.research).toMatchObject([{ id: r.researchId, status: 'queued' }]);
  expect(await count(s, 'workflow_versions')).toBe(0);
});

test('a paused strategy agent does nothing; tenants cannot see each other', async () => {
  const s = await setup();
  await addNode(s, 'idea');
  await setAgentPaused(s.admin, 'strategy', true);
  await expect(chat(s.emp, 'hello', writerStub('hi'))).rejects.toThrow(AgentPausedError);
  await expect(analyse(s.admin)).rejects.toThrow(AgentPausedError);
  expect(await count(s, 'chat_messages')).toBe(0);
  const { actor: other } = await org(s.db, 'b@y.test');
  expect((await workspace(other)).nodes).toHaveLength(0);
  expect((await workspace(other)).messages).toHaveLength(0);
});

test('research is its own agent: pausing it stops research, and its summary is its output', async () => {
  const s = await setup();
  await setAgentPaused(s.admin, 'research', true);
  await expect(startResearch(s.emp, 'x')).rejects.toThrow(AgentPausedError);
  await setAgentPaused(s.admin, 'research', false);
  const job = await startResearch(s.emp, 'supplier terms');
  await setAgentPaused(s.admin, 'research', true);
  await expect(runResearch(s.admin, job, async () => ({ summary: 's', evidence: [] }))).rejects.toThrow(AgentPausedError);
  await setAgentPaused(s.admin, 'research', false);
  await runResearch(s.admin, job, async () => ({ summary: 'Two notes.', evidence: [{ ref: 'https://example.test/n', note: 'n' }] }));
  expect(await listOutputs(s.admin, 'research')).toMatchObject([{ kind: 'research_summary' }]);
  expect(await listOutputs(s.admin, 'strategy')).toHaveLength(0);
});
