import { expect, test } from 'vitest';
import { guardClaims, NOT_DONE } from '../agents/writer.ts';
import { CutOffError } from '../agents/llm.ts';
import { buildInThread, CUT_OFF, messages, newThread, splitParts } from '../chat/chat.ts';
import type { Jev } from '../decisions/jev.ts';
import { buildWorkflow, type DraftReply, type DraftRequest, type Drafter } from '../workflows/builder.ts';
import type { Definition } from '../workflows/definition.ts';
import { appDb, org } from './helpers.ts';

// A long pasted procedure is read in parts, and the reply says only what is really in. Nothing is reported as built that was not.
const adds: Jev = { threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: 'add', confidence: 0.95, probabilities: { add: 0.95 } } } }; } } };
const def = (id: string, label: string): Definition => ({
  name: 'Handle a request', summary: 'Handle a request from start to end.', trigger: { type: 'manual', label: 'You start it' },
  steps: [{ id, type: 'compute', label }],
});
function drafter(replies: (DraftReply | Error)[]): Drafter & { calls: DraftRequest[] } {
  const calls: DraftRequest[] = [];
  return { model: 'stub', promptVersion: 'stub', calls, async draft(req) { calls.push(req); const r = replies[Math.min(calls.length - 1, replies.length - 1)]; if (r instanceof Error) throw r; return r; } };
}
const para = (n: number) => `Rule ${n}: ${'the team checks the details and records them. '.repeat(14)}`;
const long = [1, 2, 3, 4].map(para).join('\n\n'); // well over one part

test('a long message is split at blank lines into parts that each fit, and too long a message is refused', () => {
  expect(splitParts('short')).toEqual(['short']);
  const parts = splitParts(long);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts.every((p) => p.length <= 1500)).toBe(true);
  const flat = (x: string) => x.replace(/\s+/g, ' ').trim();
  expect(flat(parts.join(' '))).toBe(flat(long)); // nothing lost, nothing added
  expect(() => splitParts(Array.from({ length: 40 }, (_, i) => para(i)).join('\n\n'))).toThrow('too long');
});

test('every part that was built is said to be in, and a part that fails is said not to be: the canvas matches the words', async () => {
  const db = await appDb(), o = await org(db);
  const d = drafter([{ definition: def('first', 'Read the details') }, { definition: { ...def('x', 'Nonsense'), steps: [{ id: 'x', type: 'run_code', label: 'Run a script' }] } }]);
  const tid = await newThread(o.actor, { title: 'Rules', agent: 'builder' });
  await buildInThread(o.actor, { drafter: d, jev: adds }, tid, long);
  const said = (await messages(o.actor, tid)).filter((m) => m.role === 'agent').map((m) => m.content).join('\n');
  expect(said).toMatch(/read it in \d+ parts/);
  expect(said).toContain('Part 1 is in');
  expect(said).toContain('Started the workflow');
  expect(said).toContain('Read the details');
  expect(said).toMatch(/Part 2 was not added, and neither were the parts after it/);
  expect(said).toContain('asks for something workflows cannot do'); // the real reason, not "unreachable"
  const wf = (await o.actor.dal.find<{ id: string; name: string }>('workflows')).find((w) => w.name === 'Handle a request')!;
  const [ver] = await o.actor.dal.find<{ definition: Definition }>('workflow_versions', { workflow_id: wf.id });
  expect(ver.definition.steps.map((s) => s.label)).toEqual(['Read the details']); // exactly what the words promised
  expect(d.calls.some((c) => c.problems?.length)).toBe(true); // the refused part got one more try, told what was wrong
});

test('when the model runs out of room the reply says so plainly, creates nothing, and does not claim anything', async () => {
  const db = await appDb(), o = await org(db);
  const tid = await newThread(o.actor, { title: 'Rules', agent: 'builder' });
  await buildInThread(o.actor, { drafter: drafter([new CutOffError('x')]), jev: adds }, tid, 'Describe the first step.');
  expect((await messages(o.actor, tid)).at(-1)!.content).toBe(CUT_OFF);
  expect((await o.actor.dal.find<{ name: string }>('workflows')).filter((w) => !/ agent$/i.test(w.name))).toEqual([]);
});

test('a model that names a helper who cannot do a step does not sink the draft: the platform assigns the right one', async () => {
  const db = await appDb(), o = await org(db);
  const wrong = def('s1', 'Pick who handles it'); // the model puts a route step with a helper that cannot route
  (wrong.steps[0] as { type: string }).type = 'route';
  (wrong.steps[0] as { agents?: string[] }).agents = ['admin'];
  const r = await buildWorkflow(o.actor, drafter([{ definition: wrong }]), { request: 'Handle a request' });
  expect(r.status).toBe('drafted');
  if (r.status === 'drafted') expect(r.diagram.nodes.at(-1)!.by).not.toContain('Admin');
});

test('model-written text that says something was built, created or set up gets the plain note; a plain draft does not', () => {
  for (const t of ['I have built the workflow for you.', 'The workflow has been created.', "I've set up your process.", 'Your process was added and configured successfully.']) expect(guardClaims(t), t).toContain(NOT_DONE);
  for (const t of ['Here is a draft for you to check.', 'I will draft a reply once you confirm the dates.']) expect(guardClaims(t), t).toBe(t);
});
