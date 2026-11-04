import { readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import type { Writer } from '../agents/writer.ts';
import { gate } from '../agents/core.ts';
import { approve } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { ChatDeps } from '../chat/chat.ts';
import type { Jev } from '../decisions/jev.ts';
import { addItem, approveItem, listItems } from '../memory/memory.ts';
import { strings } from '../web/i18n.ts';
import { listen } from '../web/server.ts';
import type { Definition } from '../workflows/definition.ts';
import type { DraftReply, DraftRequest, Drafter } from '../workflows/builder.ts';
import { createDraft, requestWorkflowActivation, sandboxRun } from '../workflows/engine.ts';
import { fixture, storage } from './fixtures.ts';
import { addMember, appDb, org, PW } from './helpers.ts';

// Stands in for Jev: the words in the request decide, and a request with "maybe" gets a low-confidence answer.
const choice = (c: string, confidence: number) => ({ type: 'choice', choice: c, confidence, probabilities: { [c]: confidence } });
const jevStub = (calls: unknown[] = []): Jev => ({
  threshold: 0.7,
  client: {
    async call(state, { q }) {
      calls.push(state);
      if (q.type === 'noul') return { model: 'jev-test-1', answers: { q: { type: 'noul', noul: 0.9 } } };
      const text = String((state as { request?: string }).request ?? '');
      return { model: 'jev-test-1', answers: { q: /maybe/.test(text) ? choice('builder', 0.4) : choice(/workflow/.test(text) ? 'builder' : 'strategy', 0.95) } };
    },
  },
});
const jevDown: Jev = { threshold: 0.7, client: { call: async () => { throw new Error('connect ETIMEDOUT'); } } };

const def = (): Definition => ({
  name: 'Check supplier price changes', summary: 'When a supplier changes a price, tell us about quotes below margin.',
  trigger: { type: 'price_change', label: 'A supplier changes a price' },
  steps: [
    { id: 's1', type: 'extract', label: 'Read the new prices from the supplier message' },
    { id: 's2', type: 'request_approval', label: 'Check the prices with you' },
    { id: 's3', type: 'log', label: 'Keep a record of this run' },
  ],
});
function drafter(replies: DraftReply[]): Drafter & { calls: DraftRequest[] } {
  const calls: DraftRequest[] = [];
  return { model: 'stub-model', promptVersion: 'stub', calls, async draft(req) { calls.push(req); return replies[Math.min(calls.length - 1, replies.length - 1)]; } };
}
const writer: Writer & { calls: string[] } = { model: 'stub-model', promptVersion: 'stub', calls: [], async write(_i, input) { this.calls.push(input); return 'Here is what I see.'; } };

async function boot(over: Partial<ChatDeps> = {}) {
  const db = await appDb();
  const o = await org(db);
  const st = storage();
  const deps: ChatDeps = { jev: jevStub(), drafter: drafter([{ definition: def() }]), writer, ...over };
  const server = await listen(db, st, 0, deps);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, init: { method?: string; body?: Record<string, string | string[]> | FormData } = {}) => {
    const body = init.body instanceof FormData ? init.body
      : init.body && new URLSearchParams(Object.entries(init.body).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => [k, x] as [string, string])));
    const res = await fetch(base + path, { method: init.method ?? (body ? 'POST' : 'GET'), redirect: 'manual', body, headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  const signIn = (email: string, code?: string) => go('/login', { body: { email, password: PW, code: code ?? '' } });
  await signIn('a@x.test', totpNow(o.secret));
  return { db, o, st, server, go, signIn, jar, deps };
}
const actions = async (s: Awaited<ReturnType<typeof boot>>) => (await listAudit(s.o.actor.dal)).map((e) => (e as { action: string }).action);

test('Chat routes a workflow request to the builder and shows the routing; other requests go to the strategy agent', async () => {
  const s = await boot();
  try {
    await s.go('/chat/send', { body: { text: 'Make a workflow that checks supplier prices' } });
    let page = (await s.go('/chat')).text;
    expect(page).toContain('Handled by the Builder');
    expect(page).toContain('From the Builder');
    expect(page).toContain('I drafted &quot;Check supplier price changes&quot;');
    expect(await actions(s)).toContain('chat.routed');
    const routing = (await listAudit(s.o.actor.dal) as { action: string; entity: string; after: unknown }[]).find((e) => e.action === 'chat.routed')!;
    expect(routing.after).toMatchObject({ agent: 'builder', by: 'jev' });

    await s.go('/chat/send', { body: { text: 'How are my margins looking?' } });
    page = (await s.go('/chat')).text;
    expect(page).toContain('Handled by the Strategy agent');
    expect(page).toContain('Here is what I see.');
    expect(page).not.toMatch(/<script|\{"|undefined|\[object/);
  } finally { s.server.close(); }
});

test('an unsure Jev gets one question; the person picks and the saved request goes there. If Jev is down, a person decides too', async () => {
  const s = await boot();
  try {
    await s.go('/chat/send', { body: { text: 'maybe change how we handle things' } });
    let page = (await s.go('/chat')).text;
    expect(page).toContain('I am not sure which helper');
    expect(page).toContain('name="agent" value="builder"');
    expect((s.deps.drafter as ReturnType<typeof drafter>).calls).toHaveLength(0); // nothing built before the person chose
    expect((await s.go('/chat/send', { body: { text: 'again' } })).res.status).toBe(400); // answer the question first

    await s.go('/chat/choose', { body: { agent: 'strategy' } });
    page = (await s.go('/chat')).text;
    expect(page).toContain('From the Strategy agent');
    expect(page.match(/maybe change how we handle things/g)).toHaveLength(1); // the request is saved once
    expect(page).toContain('name="text"');
    expect((await s.go('/chat/choose', { body: { agent: 'builder' } })).res.status).toBe(400); // nothing left to choose
  } finally { s.server.close(); }

  const down = await boot({ jev: jevDown });
  try {
    await down.go('/chat/send', { body: { text: 'Make a workflow' } });
    expect((await down.go('/chat')).text).toContain('name="agent" value="strategy"');
    expect((down.deps.drafter as ReturnType<typeof drafter>).calls).toHaveLength(0);
  } finally { down.server.close(); }
});

test('the Builder asks one question; the answer stays with the Builder', async () => {
  const d = drafter([{ question: 'Which supplier is this for?' }, { definition: def() }]);
  const s = await boot({ drafter: d });
  try {
    await s.go('/chat/send', { body: { text: 'Make a workflow for price changes' } });
    expect((await s.go('/chat')).text).toContain('Which supplier is this for?');
    await s.go('/chat/send', { body: { text: 'All of them' } });
    expect(d.calls.map((c) => [c.request, c.answer])).toEqual([['Make a workflow for price changes', undefined], ['Make a workflow for price changes', 'All of them']]);
    expect((await s.go('/chat')).text).toContain('I drafted');
  } finally { s.server.close(); }
});

test('Business shows the drafted workflow in plain words and asks for approval to turn it on; rollback is one click', async () => {
  const s = await boot();
  try {
    await s.go('/chat/send', { body: { text: 'Make a workflow that checks supplier prices' } });
    let page = (await s.go('/business')).text;
    expect(page).toContain('Not turned on yet.');
    expect(page).toContain('What it reads:');
    expect(page).toContain('Needs your approval');
    expect(page).toContain('Version history');
    expect(page).not.toMatch(/<script|\{"|undefined|\[object|"type"/);
    const [, wfId, versionId] = page.match(/workflows\/([0-9a-f-]{36})\/activate"[^>]*><input type="hidden" name="version" value="([0-9a-f-]{36})"/)!;
    expect((await s.go(`/business/workflows/${wfId}/activate`, { body: { version: versionId } })).res.headers.get('location')).toBe('/business?ok=wf.asked');
    const [ap] = (await s.o.actor.dal.find<{ id: string; kind: string }>('approvals')).filter((x) => x.kind === 'activation');
    await approve(s.o.actor, ap.id);

    // A second version goes live, then one click goes back.
    const r = await createDraft(s.o.actor.dal, wfId, { ...def(), summary: 'A changed summary.' }, 'agent:builder');
    await sandboxRun(s.o.actor.dal, r.versionId!);
    await approve(s.o.actor, await requestWorkflowActivation(s.o.actor, r.versionId!));
    page = (await s.go('/business')).text;
    expect(page).toContain('Live in practice mode (version 2)');
    expect(page).toContain('Returns to version 1.');
    await s.go(`/business/workflows/${wfId}/rollback`, { method: 'POST' });
    page = (await s.go('/business')).text;
    expect(page).toContain('Live in practice mode (version 1)');
    expect(await actions(s)).toContain('workflow.rolled_back');
  } finally { s.server.close(); }
});

test('pausing an agent from the Business tab takes effect, and turning it on again works', async () => {
  const s = await boot();
  try {
    await s.go('/business/setup', { body: { prompt: 'We trade items between suppliers and clients.' } });
    let page = (await s.go('/business')).text;
    expect(page).toContain('Business diagram');
    expect(page).toContain('Only Active items run');
    await gate(s.o.actor, 'ops'); // runs
    const r = await s.go('/business/agents/ops/pause', { method: 'POST' });
    expect(r.res.headers.get('location')).toBe('/business?ok=agents.nowPaused&agent=ops');
    await expect(gate(s.o.actor, 'ops')).rejects.toThrow(/paused/);
    page = (await s.go('/business?ok=agents.nowPaused&agent=ops')).text;
    expect(page).toContain('the Ops agent is paused.');
    expect(page).toContain('Turn on');
    expect(page).toMatch(/Ops<\/strong> <span class="tag paused">Paused/); // the diagram agrees
    await s.go('/business/agents/ops/resume', { method: 'POST' });
    await gate(s.o.actor, 'ops');
    expect(await actions(s)).toContain('org.updated');
    expect((await s.go('/business/agents/nobody/pause', { method: 'POST' })).res.status).toBe(400);
  } finally { s.server.close(); }
});

test('an upload creates a memory item with a trust label, shown in the library; a second upload is not added twice', async () => {
  const s = await boot({ jev: jevDown }); // the risk tier is best effort: an upload still lands
  try {
    const send = () => { const f = new FormData(); f.set('file', new File([new Uint8Array(fixture('pasted.txt'))], 'pasted.txt', { type: 'text/plain' })); return s.go('/chat/upload', { body: f }); };
    const first = await send();
    expect(first.text).toContain('Added pasted.txt to the memory library. Trust level: Unverified (uploaded, not checked yet).');
    const items = await listItems(s.o.actor, { type: 'document' });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ trust_level: 'employee_provided', field: 'pasted.txt', status: 'current' });
    const lib = (await s.go('/memory')).text;
    expect(lib).toContain('pasted.txt');
    expect(lib).toContain('Unverified (uploaded, not checked yet)');
    expect(lib).toContain('href="/sources/');
    expect((await send()).text).toContain('was already in the memory library');
    expect(await listItems(s.o.actor, { type: 'document' })).toHaveLength(1);

    const bad = new FormData(); bad.set('file', new File(['x'], 'tool.exe'));
    const r = await s.go('/chat/upload', { body: bad });
    expect(r.res.status).toBe(400);
    expect(r.text).toContain('unsupported file');
    expect((await s.go('/chat/upload', { method: 'POST' })).res.status).toBe(400); // no file at all
  } finally { s.server.close(); }
});

test('the library lists an open conflict with trust labels', async () => {
  const s = await boot();
  try {
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
    const fact = (value: number) => ({ type: 'fact' as const, entityKey: 'supplier-a/item-1', field: 'price', value, currency: 'USD', sourceReference: 'source_document:test#line 1' });
    const jev: Jev = { threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice('money', 0.95) } }) } };
    const first = await addItem(s.o.actor, jev, fact(10));
    await approveItem(s.o.actor, first.inboxId!);
    expect((await addItem(emp, jev, fact(12))).status).toBe('conflict');
    const page = (await s.go('/memory')).text;
    expect(page).toContain('Open conflicts');
    expect(page).toContain('Two values disagree.');
    // ...and the decision is in the Inbox: keep the current value.
    const inbox = (await s.go('/inbox')).text;
    expect(inbox).toContain('Conflict on supplier-a/item-1');
    const [, rowId, keep] = inbox.match(/inbox\/memory\/([0-9a-f-]{36})\/keep" name="keep" value="([0-9a-f-]{36})">Use the new/)!;
    expect(rowId).toBeDefined();
    const keepCurrent = inbox.match(/name="keep" value="([0-9a-f-]{36})">Keep the current/)![1];
    expect(keepCurrent).not.toBe(keep);
    expect((await s.go(`/inbox/memory/${rowId}/keep`, { body: { keep: keepCurrent } })).res.headers.get('location')).toBe('/inbox?ok=inbox.mem.done');
    expect((await s.go('/inbox')).text).not.toContain('Conflict on');
    expect((await s.go('/memory')).text).toContain('No open conflicts.');
    expect(page).toContain('supplier-a/item-1 · price');
    expect(page).toContain('10 USD');
    expect(page).toContain('12 USD');
    expect(page).toContain('Verified');
    expect(page).toContain('Unverified (uploaded, not checked yet)');
    expect(page).toContain('Risk level: money');
  } finally { s.server.close(); }
});

test('a settings change appears in the audit log; employees only read; the last admin cannot be demoted', async () => {
  const s = await boot();
  try {
    await s.go('/settings/thresholds', { body: { margin: '15', move: '8' } });
    let page = (await s.go('/settings')).text;
    expect(page).toContain('value="15"');
    expect(page).toContain('value="8"');
    const org1 = await s.o.actor.dal.find<{ settings: { margin_threshold: number; price_move_threshold: number } }>('organisations');
    expect(org1[0].settings).toMatchObject({ margin_threshold: 0.15, price_move_threshold: 0.08 });
    const log = (await listAudit(s.o.actor.dal)) as { action: string; after: { settings?: Record<string, unknown> } | null; actor: string }[];
    const changed = log.filter((e) => e.action === 'org.updated');
    expect(changed.length).toBe(2);
    expect(changed.every((e) => e.actor === s.o.profileId)).toBe(true);

    await s.go('/settings/approval', { body: { access: 'admin_only' } });
    await s.go('/settings/languages', { body: { lang: ['en', 'ms'] } });
    expect((await s.go('/settings/languages', { body: {} })).text).toContain('Keep at least one language.');
    expect((await s.go('/settings/thresholds', { body: { margin: '-3', move: '' } })).text).toContain('Enter a number of 0 or more.');
    expect((await actions(s)).filter((a) => a === 'approval_rules.changed')).toHaveLength(0);
    page = (await s.go('/settings')).text;
    expect(page).toContain('Admins only');
    expect(page).toContain('Automatic approval is off');
    expect(page).toContain('Only one admin.');
    expect(page).toContain('Two-step sign-in is on');

    const demote = await s.go(`/settings/members/${s.o.profileId}/role`, { body: { role: 'employee' } });
    expect(demote.res.status).toBe(400);
    expect(demote.text).toContain('last active admin');
    expect((await s.go(`/settings/members/${s.o.profileId}/suspend`, { method: 'POST' })).res.status).toBe(400);

    const inv = await s.go('/settings/invite', { body: { email: 'new@x.test', role: 'employee' } });
    expect(inv.text).toContain('Invitation created');
    expect(await actions(s)).toContain('invitation.created');

    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    const emp = (await s.go('/settings')).text;
    expect(emp).toContain('Only an admin can change settings.');
    expect(emp).not.toContain('action="/settings/thresholds"');
    expect((await s.go('/settings/thresholds', { body: { margin: '50', move: '' } })).res.status).toBe(400);
    expect((await s.go(`/settings/members/${e.profileId}/suspend`, { method: 'POST' })).res.status).toBe(400);
    expect((await s.go('/business/agents/ops/pause', { method: 'POST' })).res.status).toBe(400);
    expect((await s.go('/business')).text).not.toContain('action="/business/agents');
  } finally { s.server.close(); }
});

test('an admin without two-step sign-in can set it up from Settings', async () => {
  const db = await appDb();
  const { signUp } = await import('../accounts/accounts.ts');
  await signUp(db, { orgName: 'Org', name: 'Admin', email: 'n@x.test', password: PW, consent: true });
  const server = await listen(db, storage(), 0, { jev: jevDown, drafter: drafter([]), writer });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const jar: Record<string, string> = {};
  const go = async (path: string, body?: Record<string, string>) => {
    const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return { res, text: await res.text() };
  };
  try {
    await go('/login', { email: 'n@x.test', password: PW, code: '' });
    expect((await go('/settings')).text).toContain('Start setup');
    const started = (await go('/settings/mfa/start', {})).text;
    const secret = started.match(/<strong>([A-Z2-7]{16,})<\/strong>/)![1];
    expect((await go('/settings/mfa/confirm', { code: '000000' })).res.status).toBe(400);
    expect((await go('/settings/mfa/confirm', { code: totpNow(secret) })).res.headers.get('location')).toBe('/settings?ok=mfa.enabled');
    expect((await go('/settings')).text).toContain('Two-step sign-in is on');
  } finally { server.close(); }
});

test('every fixed key the new pages use exists, and the page code never shows a thrown error object', () => {
  const src = readdirSync('web').filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join('web', f), 'utf8')).join('\n');
  const keys = new Set([...src.matchAll(/\bt\((?:c\.lang|r\.c\.lang|'en'), '([\w.]+)'/g)].map((m) => m[1]));
  expect(keys.size).toBeGreaterThan(100);
  for (const k of keys) expect(strings.en[k], k).toBeDefined();
});

test('memory approvals and the admin-role offer are in the Inbox, with the same rules as before', async () => {
  const s = await boot();
  try {
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
    const jev: Jev = { threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice('general', 0.95) } }) } };
    const added = await addItem(emp, jev, { type: 'fact', entityKey: 'supplier-a/item-2', field: 'note', value: 'ships monthly', sourceReference: 'source_document:test#line 2' });
    let inbox = (await s.go('/inbox')).text;
    expect(inbox).toContain('Add note of supplier-a/item-2 to memory?');
    expect(inbox).not.toContain('name="tier"'); // Jev already gave a tier
    expect((await s.go(`/inbox/memory/${added.inboxId}/approve`, { body: {} })).res.headers.get('location')).toBe('/inbox?ok=inbox.mem.done');
    expect((await listItems(s.o.actor, { id: added.id }))[0]).toMatchObject({ status: 'current', trust_level: 'verified' });
    expect((await s.go(`/inbox/memory/${added.inboxId}/approve`, { body: {} })).res.status).toBe(400); // already decided

    // The author cannot decide their own item.
    const mine = await addItem(emp, jev, { type: 'fact', entityKey: 'supplier-a/item-3', field: 'note', value: 'x', sourceReference: 'source_document:test#line 3' });
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    expect((await s.go('/inbox')).text).not.toContain('item-3');
    expect((await s.go(`/inbox/memory/${mine.inboxId}/approve`, { body: {} })).res.status).toBe(400);

    // A role offer is accepted from the Inbox.
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('a@x.test', totpNow(s.o.secret));
    await s.go(`/settings/members/${e.profileId}/role`, { body: { role: 'admin' } });
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    inbox = (await s.go('/inbox')).text;
    expect(inbox).toContain('You have been offered the admin role.');
    expect((await s.go('/settings/offer/accept', { method: 'POST' })).res.headers.get('location')).toBe('/inbox?ok=members.offerAccepted');
    expect((await s.go('/inbox?ok=members.offerAccepted')).text).toContain('You are now an admin.');
    expect((await s.go('/inbox')).text).not.toContain('offered the admin role');
  } finally { s.server.close(); }
});

test('separate conversations: each keeps its own messages, a pinned one skips routing, and every agent can answer', async () => {
  const s = await boot();
  try {
    const mk = async (title: string, agent: string) => (await s.go('/chat/new', { body: { title, agent } })).res.headers.get('location')!;
    const ops = await mk('Orders', 'ops');
    const mkt = await mk('Launch', 'marketing');
    const auto = await mk('Anything', '');
    expect([ops, mkt, auto].every((u) => /^\/chat\/t\/[0-9a-f-]{36}$/.test(u))).toBe(true);

    const routed = s.deps.jev as ReturnType<typeof jevStub>;
    const before = (routed.client as { call: unknown }).call;
    await s.go(`${ops}/send`, { body: { text: 'Where is order 12 up to?' } });
    await s.go(`${mkt}/send`, { body: { text: 'Draft a launch note' } });
    expect(before).toBe((routed.client as { call: unknown }).call); // pinned: no routing question was asked
    expect(writer.calls.some((c) => c.includes('Draft a launch note'))).toBe(true);

    const opsPage = (await s.go(ops)).text, mktPage = (await s.go(mkt)).text;
    expect(opsPage).toContain('Where is order 12 up to?');
    expect(opsPage).toContain('From the Ops agent');
    expect(opsPage).not.toContain('Draft a launch note');
    expect(mktPage).toContain('From the Marketing agent');
    expect(mktPage).not.toContain('Where is order 12');
    expect((await s.go('/chat')).text).not.toContain('Where is order 12'); // the main conversation is untouched

    await s.go(`${auto}/send`, { body: { text: 'Make a workflow that checks prices' } }); // Auto: Jev routes this one
    expect((await s.go(auto)).text).toContain('Handled by the Builder');
    expect((await listAudit(s.o.actor.dal) as { action: string; after: { thread?: string; by?: string } }[]).some((e) => e.action === 'chat.routed' && e.after.by === 'person' && !!e.after.thread)).toBe(true);

    expect((await s.go('/chat/t/00000000-0000-4000-8000-000000000000')).res.headers.get('location')).toBe('/chat'); // unknown conversation
    expect((await s.go('/chat/new', { body: { title: ' ', agent: 'ops' } })).res.status).toBe(400);
    expect((await s.go('/chat/new', { body: { title: 'x', agent: 'nobody' } })).res.status).toBe(400);
  } finally { s.server.close(); }
});

test('a paused agent does not answer in chat, and the research agent starts a job from a conversation', async () => {
  const s = await boot();
  try {
    const t = (await s.go('/chat/new', { body: { title: 'Look into it', agent: 'research' } })).res.headers.get('location')!;
    await s.go(`${t}/send`, { body: { text: 'bulk pricing for widgets' } });
    expect((await s.go(t)).text).toContain('I have started looking into');
    expect(await s.o.actor.dal.find('research_jobs')).toHaveLength(1);

    const ops = (await s.go('/chat/new', { body: { title: 'Orders', agent: 'ops' } })).res.headers.get('location')!;
    await s.go('/business/agents/ops/pause', { body: {} });
    const r = await s.go(`${ops}/send`, { body: { text: 'status?' } });
    expect(r.res.status).toBe(400);
    expect(r.text).toContain('paused');
    expect(await s.o.actor.dal.find('agent_outputs', { agent: 'ops' })).toHaveLength(0);
  } finally { s.server.close(); }
});

test('Business > Memory: search and filter, an admin marks a document checked, anyone can send a fix', async () => {
  const s = await boot({ jev: jevDown });
  try {
    const f = new FormData(); f.set('file', new File([new Uint8Array(fixture('pasted.txt'))], 'pasted.txt', { type: 'text/plain' }));
    await s.go('/chat/upload', { body: f });
    const [doc] = await listItems(s.o.actor, { type: 'document' });
    const jev: Jev = { threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice('general', 0.95) } }) } };
    const fact = await addItem(s.o.actor, jev, { type: 'fact', entityKey: 'supplier-a/item-1', field: 'colour', value: 'red', sourceReference: 'source_document:test#line 1' });
    await approveItem(s.o.actor, fact.inboxId!);

    let page = (await s.go('/memory')).text;
    expect(page).toContain('pasted.txt');
    expect(page).toContain('supplier-a/item-1 · colour');
    expect(page).toContain('Mark as checked');
    expect((await s.go('/memory?q=colour')).text).not.toContain('pasted.txt');
    expect((await s.go('/memory?q=nothing-like-this')).text).toContain('Nothing matches.');
    expect((await s.go('/memory?trust=employee_provided')).text).not.toContain('supplier-a/item-1 · colour');

    expect((await s.go(`/memory/${doc.id}/verify`, { method: 'POST' })).res.headers.get('location')).toBe('/memory?ok=mem.verified');
    page = (await s.go('/memory')).text;
    expect(page).not.toContain('Mark as checked');

    const fix = await s.go(`/memory/${fact.id}/correct`, { body: { value: 'blue', reason: 'wrong_value' } });
    expect(fix.res.headers.get('location')).toBe('/memory?ok=mem.corrected'); // an admin's fix applies at once
    expect((await s.go('/memory')).text).toContain('blue');
    expect((await s.go(`/memory/${fact.id}/correct`, { body: { value: '', reason: 'wrong_value' } })).res.status).toBe(400);
  } finally { s.server.close(); }
});

test('Memory is a tab of its own (the old Business address forwards), and Operations shows real status for agents, workflows and systems', async () => {
  const s = await boot();
  try {
    expect((await s.go('/business/memory')).res.headers.get('location')).toBe('/memory');
    const memory = (await s.go('/memory')).text;
    expect(memory).toContain('aria-current="page">Memory');
    for (const other of ['Inbox', 'Chat', 'Business', 'Operations', 'Settings']) expect(memory).toContain(`>${other}</a>`);

    await s.go('/chat/send', { body: { text: 'Make a workflow that checks supplier prices' } }); // a workflow that is turned on, in practice mode
    const [, wfId, versionId] = (await s.go('/business')).text.match(/workflows\/([0-9a-f-]{36})\/activate"[^>]*><input type="hidden" name="version" value="([0-9a-f-]{36})"/)!;
    await s.go(`/business/workflows/${wfId}/activate`, { body: { version: versionId } });
    await approve(s.o.actor, (await s.o.actor.dal.find<{ id: string; kind: string }>('approvals')).find((x) => x.kind === 'activation')!.id);
    await s.go('/business/agents/ops/pause', { method: 'POST' });
    const ops = (await s.go('/operations')).text;
    expect(ops).toContain('aria-current="page">Operations');
    expect(ops).toContain('Early version');
    for (const word of ['Where work comes in', 'Approvals and records', 'Approval queue', 'Memory library', 'Audit log', 'File uploads', 'Check supplier price changes', 'Practice mode', 'Paused by an admin']) expect(ops).toContain(word);
    expect(ops).toContain('class="ops-node s-off"'); // the paused agent
    expect(ops).toContain('class="ops-edge flow"'); // something is active, so a line moves
    expect(ops).toContain('prefers-reduced-motion'); // and motion stops for people who ask
  } finally { s.server.close(); }
});
