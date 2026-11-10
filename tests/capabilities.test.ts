import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import { STEP_TYPES } from '../accounts/accounts.ts';
import { AGENTS, agentsFor, CAPABILITIES, PLATFORM_DOES } from '../agents/capabilities.ts';
import { setAgentPaused } from '../agents/core.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { buildWorkflow, type Drafter } from '../workflows/builder.ts';
import { plan, validateDefinition, type Context, type Definition } from '../workflows/definition.ts';
import { applyExecution, assignAgents } from '../workflows/execution.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';

const CTX: Context = { connectors: ['web_page', 'mailbox'], flags: { whatsapp: false, third_party_send: true } };
const base = (steps: object[]): unknown => ({ name: 'Answer requests', summary: 'Handle a request.', trigger: { type: 'manual', label: 'You start it' }, steps });

// Jev stand-in: the execution question and the helper question are answered by the words of the step.
const jev = (calls: string[] = []): Jev => ({
  threshold: 0.7,
  client: { async call(state, qs) {
    const q = qs.q as JevQuestion, keys = q.type === 'choice' ? Object.keys(q.criteria) : [], text = JSON.stringify(state);
    if (keys.includes('automatic_ok')) return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: /phone|visit/i.test(text) ? 'needs_person' : 'automatic_ok', confidence: 0.95 } } };
    calls.push(keys.join(','));
    return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: /internet|research/i.test(text) && keys.includes('research') ? 'research' : keys[0], confidence: 0.95 } } };
  } },
});

test('there are seven helpers, the observer is gone, and every kind of step has at least one helper who can take it', () => {
  expect([...AGENTS]).toEqual(['builder', 'sales', 'admin', 'secretary', 'marketing', 'research', 'strategy']);
  expect(existsSync('observer')).toBe(false);
  for (const t of STEP_TYPES) expect(agentsFor({ type: t }).length, t).toBeGreaterThan(0);
  expect(agentsFor({ type: 'lookup', connector: 'web_page' }).sort()).toEqual(['builder', 'research']); // the two helpers with a browser
  expect(agentsFor({ type: 'send' }).sort()).toEqual(['builder', 'sales']);
  expect(CAPABILITIES.builder.steps).toHaveLength(STEP_TYPES.length); // the Builder can take on any step
  expect(PLATFORM_DOES).not.toContain('send'); // and the platform does not yet run anything that reaches outside by itself
});

test('a step names its helpers, and only helpers who can do that kind of step; nobody invented is accepted', () => {
  const ok = (extra: object) => validateDefinition(base([{ id: 's1', type: 'draft', label: 'Draft the reply', ...extra }]), CTX);
  expect(ok({ agents: ['sales', 'marketing'] }).ok).toBe(true); // several helpers working together
  expect(ok({}).ok).toBe(true);
  expect(ok({ agents: ['robot'] })).toMatchObject({ ok: false, problems: [expect.stringContaining('does not exist')] });
  expect(ok({ agents: [] }).ok).toBe(false);
  expect(ok({ agents: ['sales', 'marketing', 'admin', 'strategy'] }).ok).toBe(false); // at most three
  expect(ok({ agents: ['sales', 'sales'] }).ok).toBe(false);
  const route = validateDefinition(base([{ id: 's1', type: 'route', label: 'Decide where it goes', agents: ['marketing'] }]), CTX);
  expect(route).toMatchObject({ ok: false, problems: [expect.stringContaining('Marketing agent, which cannot do that kind of step')] });
  const web = validateDefinition(base([{ id: 's1', type: 'lookup', label: 'Read the public page', connector: 'web_page', agents: ['sales'] }]), CTX);
  expect(web.ok).toBe(false); // sales has no browser
  expect(validateDefinition(base([{ id: 's1', type: 'lookup', label: 'Read the public page', connector: 'web_page', agents: ['research', 'builder'] }]), CTX).ok).toBe(true);
});

test('every step is given its helper: valid suggestions are kept, Jev picks between several, the Builder leads when nobody can be chosen', async () => {
  const s = await org(await appDb());
  const calls: string[] = [];
  const d = base([
    { id: 's1', type: 'lookup', label: 'Look up the price list' },
    { id: 's2', type: 'lookup', label: 'Research the market on the internet' },
    { id: 's3', type: 'draft', label: 'Draft the reply', agents: ['marketing', 'robot'] }, // a made-up helper is dropped, the real one kept
    { id: 's4', type: 'route', label: 'Decide where it goes', agents: ['marketing'] }, // marketing cannot route: dropped, a real choice is made
  ]) as Definition;
  const out = await assignAgents(s.actor, jev(calls), d);
  expect(out.steps.map((x) => x.agents)).toEqual([['builder'], ['research'], ['marketing'], ['builder']]);
  expect(calls.length).toBeGreaterThan(0); // Jev was asked wherever there was a real choice
  const none = await assignAgents(s.actor, undefined, d);
  expect(none.steps.every((x) => x.agents?.length)).toBe(true); // without Jev: still handled, by the Builder
  expect(none.steps[1].agents).toEqual(['builder']);
  const down: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('down'); } } };
  expect((await assignAgents(s.actor, down, d)).steps.map((x) => x.agents?.[0])).toEqual(['builder', 'builder', 'marketing', 'builder']);
});

test('the platform only does by itself what it can run: the rest is finished by a person, and what no helper can do is a person\'s own job', async () => {
  const s = await org(await appDb());
  const d = base([
    { id: 's1', type: 'lookup', label: 'Read the price list' },
    { id: 's2', type: 'request_approval', label: 'Check it with you' },
    { id: 's3', type: 'update_record', label: 'Update the price sheet' }, // Jev says fine, but the platform does not run record changes yet
    { id: 's4', type: 'notify', label: 'Tell the team' },
    { id: 's5', type: 'draft', label: 'Phone the supplier to confirm' }, // beyond what any helper can do
  ]) as Definition;
  const out = await applyExecution(s.actor, jev(), d);
  expect(out.steps.map((x) => x.execution)).toEqual(['automatic', 'automatic', 'assisted', 'automatic', 'manual']);
  expect(out.steps[2].evidence).toEqual(['record_change']); // a helper prepares it, a person finishes it, and proof is required
  expect(out.steps[4]).toMatchObject({ owner: 'employee', evidence: ['confirmation_text'] });
});

test('a drafted workflow shows who does each step, in the plan and on the canvas', async () => {
  const s = await org(await appDb());
  const drafter: Drafter = { model: 'stub', promptVersion: 'stub', async draft() { return { definition: base([
    { id: 's1', type: 'extract', label: 'Read the request' }, { id: 's2', type: 'draft', label: 'Draft the reply', agents: ['sales'] },
  ]) }; } };
  const r = await buildWorkflow(s.actor, drafter, { request: 'x', jev: allowPrivacy(jev()) });
  if (r.status !== 'drafted') throw new Error('not drafted');
  expect(r.plan.text).toContain('Who does what:');
  expect(r.plan.text).toContain('Draft the reply: Sales and service agent');
  expect(r.diagram.nodes.filter((n) => n.by).map((n) => n.by)).toEqual(['Builder agent', 'Sales and service agent']);
  expect(plan(base([{ id: 's1', type: 'extract', label: 'Read it' }]) as Definition).text).not.toContain('Who does what'); // nothing extra when no one is named
});

test('pausing works for the six helpers, and there is no observer to pause', async () => {
  const s = await org(await appDb());
  await expect(setAgentPaused(s.actor, 'observer' as never, true)).rejects.toThrow('unknown agent');
  await setAgentPaused(s.actor, 'marketing', true);
  await setAgentPaused(s.actor, 'marketing', false);
});

test('a workflow reads only from, and writes only to, places the platform can reach; anything else is refused in plain words', () => {
  const one = (step: object, ctx: Context = CTX) => validateDefinition(base([{ id: 's1', label: 'A step', ...step }]), ctx);
  const say = (r: ReturnType<typeof one>) => (r.ok ? '' : r.problems.join(' '));
  // Places that exist
  for (const [type, source] of [['extract', 'mailbox'], ['extract', 'uploads'], ['lookup', 'memory'], ['lookup', 'web_page']]) expect(one({ type, source }).ok, `${type} from ${source}`).toBe(true);
  expect(one({ type: 'notify', channel: 'inbox' }).ok).toBe(true);
  expect(validateDefinition(base([{ id: 's0', type: 'request_approval', label: 'Check with you' }, { id: 's1', type: 'send', label: 'Email the client', channel: 'email' }]), CTX).ok).toBe(true);
  // Places that do not: web search, a phone, text messages, social media, and a source on the wrong kind of step
  expect(say(one({ type: 'lookup', source: 'web_search' }))).toMatch(/Searching the web is not available yet.*memory|Searching the web is not available yet/);
  expect(say(one({ type: 'extract', source: 'memory' }))).toContain('cannot reach');
  expect(say(one({ type: 'notify', channel: 'sms' }))).toMatch(/text messages or social media/);
  expect(say(one({ type: 'notify', channel: 'email' }))).toContain('cannot reach'); // a note to the team lands in the Inbox, not in someone's mail
  expect(say(one({ type: 'compute', source: 'memory' }))).toContain('Only Read and Look up');
  expect(say(one({ type: 'draft', channel: 'inbox' }))).toContain('Only Notify and Send');
  // Switched off is said too
  expect(say(validateDefinition(base([{ id: 's0', type: 'request_approval', label: 'Check' }, { id: 's1', type: 'send', label: 'Message them', channel: 'whatsapp' }]), CTX))).toContain('WhatsApp');
  expect(one({ type: 'extract', source: 'mailbox' }, { ...CTX, connectors: [] }).ok).toBe(true); // a plan may be drawn before the mail is connected; running it needs the connection
  // A web page source runs the page reader and is handled by the helpers with a browser, exactly like the connector
  expect(say(one({ type: 'lookup', source: 'web_page', agents: ['sales'] }))).toContain('cannot do that kind of step');
  // The plan says where, in plain words
  const ok = one({ type: 'lookup', source: 'memory', label: 'Find the usual price' });
  expect(ok.ok && plan(ok.def).text).toContain('Find the usual price (what your business already knows)');
});
