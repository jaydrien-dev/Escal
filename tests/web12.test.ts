import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { totpNow } from '../accounts/crypto.ts';
import type { Writer } from '../agents/writer.ts';
import { gate } from '../agents/core.ts';
import { approve } from '../approvals/approvals.ts';
import { listAudit } from '../audit/audit.ts';
import type { ChatDeps } from '../chat/chat.ts';
import type { Jev, JevQuestion } from '../decisions/jev.ts';
import { addItem, approveItem, listItems } from '../memory/memory.ts';
import { strings } from '../web/i18n.ts';
import { listen } from '../web/server.ts';
import type { Definition } from '../workflows/definition.ts';
import type { DraftReply, DraftRequest, Drafter } from '../workflows/builder.ts';
import { createDraft, requestWorkflowActivation, sandboxRun } from '../workflows/engine.ts';
import { fixture, storage } from './fixtures.ts';
import { guessImapHost } from '../integrations/mailbox.ts';
import { assign } from '../accounts/accounts.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// Stands in for Jev: the words in the request pick the agent, and a request with "maybe" gets a low-confidence answer.
const choice = (c: string, confidence: number) => ({ type: 'choice', choice: c, confidence, probabilities: { [c]: confidence } });
const jevStub = (calls: unknown[] = []): Jev => ({
  threshold: 0.7,
  client: {
    async call(state, { q }) {
      if ('allowed' in ((q as { criteria?: object }).criteria ?? {})) return { model: 'jev-test-1', answers: { q: choice('allowed', 0.95) } }; // the privacy check
      calls.push(state);
      if (q.type === 'noul') return { model: 'jev-test-1', answers: { q: { type: 'noul', noul: 0.9 } } };
      const text = String((state as { request?: string }).request ?? '');
      if (q.type === 'choice' && 'client' in q.criteria) return { model: 'jev-test-1', answers: { q: choice(/new client/i.test(text) ? 'client' : 'other', 0.95) } }; // is this chat about one client
      if (q.type === 'choice' && 'build' in q.criteria) return { model: 'jev-test-1', answers: { q: choice(/workflow/.test(text) ? 'build' : 'work', 0.95) } }; // the Builder: a workflow, or day-to-day work
      return { model: 'jev-test-1', answers: { q: /maybe/.test(text) ? choice('builder', 0.4) : choice(/workflow/.test(text) ? 'builder' : /look into/i.test(text) ? 'research' : /order/.test(text) ? 'builder' : /launch/.test(text) ? 'marketing' : 'plan', 0.95) } };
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
  const deps: ChatDeps = { jev: jevStub(), drafter: drafter([{ definition: def() }]), writer, clientReader: async (t) => ({ name: t.match(/called ([A-Z][a-z]+(?: [A-Z][a-z]+)*)/)?.[1] }), ...over };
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
  // Starts a chat session from the landing box and returns the session's address.
  const chat = async (text: string) => (await go('/chat/start', { body: { text } })).res.headers.get('location')!;
  return { db, o, st, server, go, signIn, jar, deps, chat, base };
}
const actions = async (s: Awaited<ReturnType<typeof boot>>) => (await listAudit(s.o.actor.dal)).map((e) => (e as { action: string }).action);

test('Chat routes a workflow request to the builder and shows the routing; other requests go to the strategy agent', async () => {
  const s = await boot();
  try {
    const path = await s.chat('Make a workflow that checks supplier prices');
    let page = (await s.go(path)).text;
    expect(page).toContain('Handled by the Builder');
    expect(page).toContain('From the Builder');
    expect(page).toContain('Started the workflow');
    expect(await actions(s)).toContain('chat.routed');
    const routing = (await listAudit(s.o.actor.dal) as { action: string; entity: string; after: unknown }[]).find((e) => e.action === 'chat.routed')!;
    expect(routing.after).toMatchObject({ agent: 'builder', by: 'jev' });

    await s.go(`${path}/send`, { body: { text: 'How are my margins looking?' } }); // same session, another agent
    page = (await s.go(path)).text;
    expect(page).toContain('Handled by the Admin agent');
    expect(page).toContain('Here is what I see.');
    expect(page).not.toMatch(/\{"|undefined|\[object/);
  } finally { s.server.close(); }
});

test('an unsure Jev hands the message to the Admin helper and nobody is picked for the person; the next message is routed again. If Jev is down, nothing is guessed', async () => {
  const s = await boot();
  try {
    const path = await s.chat('maybe change how we handle things');
    let page = (await s.go(path)).text;
    expect(page).toContain('From the Admin agent');
    expect(page).not.toContain('I am not sure who should take this yet');
    expect(page).not.toContain('name="agent"'); // no agent buttons or pickers anywhere
    expect((await s.go('/chat')).text).not.toContain('name="agent"');
    expect((s.deps.drafter as ReturnType<typeof drafter>).calls).toHaveLength(0); // nothing built on a guess

    await s.go(`${path}/send`, { body: { text: 'How are my margins looking?' } }); // answers the question; routed afresh
    page = (await s.go(path)).text;
    expect(page).toContain('From the Admin agent');
    expect(page.match(/<p class="msg-text">maybe change how we handle things/g)).toHaveLength(1); // the first message is saved once
  } finally { s.server.close(); }

  const down = await boot({ jev: jevDown });
  try {
    const path = await down.chat('Make a workflow');
    expect((await down.go(path)).text).toContain('I am not sure who should take this yet');
    expect((down.deps.drafter as ReturnType<typeof drafter>).calls).toHaveLength(0);
    expect(await down.o.actor.dal.find('agent_outputs')).toHaveLength(0);
  } finally { down.server.close(); }
});

test('Business shows the drafted workflow in plain words and asks for approval to turn it on; rollback is one click', async () => {
  const s = await boot();
  try {
    await s.chat('Make a workflow that checks supplier prices');
    let page = (await s.go('/business')).text;
    expect(page).toContain('Not turned on yet.');
    expect(page).toContain('What it reads:');
    expect(page).toContain('Needs your approval');
    expect(page).toContain('Version history');
    expect(page).not.toMatch(/\{"|undefined|\[object|"type"/);
    expect(page.match(/<script/g)).toHaveLength(1); // only the page's own live-update script, allowed by hash
    const [, wfId, versionId] = page.match(/workflows\/([0-9a-f-]{36})\/activate"[^>]*><input type="hidden" name="version" value="([0-9a-f-]{36})"/)!;
    expect((await s.go(`/business/workflows/${wfId}/activate`, { body: { version: versionId } })).res.headers.get('location')).toBe('/business?ok=wf.turnedOn'); // one tap: the admin's tap is the approval
    expect((await s.o.actor.dal.find<{ kind: string; status: string }>('approvals')).filter((x) => x.kind === 'activation').map((x) => x.status)).toEqual(['approved']);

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
    await gate(s.o.actor, 'builder'); // runs
    const r = await s.go('/business/agents/builder/pause', { method: 'POST' });
    expect(r.res.headers.get('location')).toBe('/business?ok=agents.nowPaused&agent=builder');
    await expect(gate(s.o.actor, 'builder')).rejects.toThrow(/paused/);
    page = (await s.go('/business?ok=agents.nowPaused&agent=builder')).text;
    expect(page).toContain('the Builder is paused.');
    const helpers = (await s.go('/helpers')).text; // and the Helpers tab says so and offers to turn it on
    expect(helpers).toMatch(/Builder<\/strong><\/span> <span class="tag paused">Paused/);
    expect(helpers).toContain('Turn on');
    expect(page).toMatch(/Builder<\/strong> <span class="tag paused">Paused/); // the diagram agrees
    await s.go('/business/agents/builder/resume', { method: 'POST' });
    await gate(s.o.actor, 'builder');
    expect(await actions(s)).toContain('org.updated');
    expect((await s.go('/business/agents/nobody/pause', { method: 'POST' })).res.status).toBe(400);
  } finally { s.server.close(); }
});

test('an upload creates a memory item with a trust label, shown in the library; a second upload is not added twice', async () => {
  const s = await boot(); // the risk tier is best effort: an upload still lands
  try {
    const sess = await s.chat('Here is a document');
    const send = () => { const f = new FormData(); f.set('file', new File([new Uint8Array(fixture('pasted.txt'))], 'pasted.txt', { type: 'text/plain' })); return s.go(`${sess}/upload`, { body: f }); };
    const first = await send();
    expect(first.text).toContain('Received pasted.txt.');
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
    const r = await s.go(`${sess}/upload`, { body: bad });
    expect(r.res.status).not.toBe(400); // nothing is refused: a file we cannot read is kept
    expect((await listItems(s.o.actor, { type: 'document' })).map((i) => i.field)).toContain('tool.exe');
    expect((await s.go(`${sess}/upload`, { method: 'POST' })).res.status).toBe(400); // no file at all
  } finally { s.server.close(); }
});

test('an upload is read in the background; an admin archives and restores a document; tidy-up cards reach the Inbox', async () => {
  const read: string[] = [];
  const s = await boot({ assist: { model: 'stub', promptVersion: 's', async extract(r) { read.push(r.documentId); return []; } } });
  try {
    const sess = await s.chat('Here is a document');
    const up = new FormData(); up.set('file', new File([fixture('pasted.txt')], 'pasted.txt'));
    expect((await s.go(`${sess}/upload`, { body: up })).res.status).toBe(200); // answered once the original is stored
    const state = async () => (await s.o.actor.dal.find<{ processing: string }>('source_documents'))[0].processing;
    for (let i = 0; i < 100 && (await state()) !== 'extracted'; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await state()).toBe('extracted'); // then read, without the person waiting
    expect(read).toHaveLength(1);

    const [doc] = await listItems(s.o.actor, { type: 'document' });
    expect((await s.go(`/memory/${doc.id}/archive`, { method: 'POST' })).res.headers.get('location')).toBe('/memory?ok=mem.archived');
    expect((await s.go('/memory')).text).not.toContain('pasted.txt');
    let page = (await s.go('/memory?show=archived')).text;
    expect(page).toContain('pasted.txt');
    expect(page).toContain(`action="/memory/${doc.id}/restore"`);
    expect((await s.go(`/memory/${doc.id}/restore`, { method: 'POST' })).res.headers.get('location')).toBe('/memory?ok=mem.restored');
    expect((await s.go('/memory')).text).toContain('pasted.txt');
    expect((await s.go('/memory?ok=mem.restored')).text).toContain('Restored. It is in use again.');

    const old = async (field: string) => { const r = await addItem(s.o.actor, jevStub(), { type: 'fact', entityKey: 'supplier-a', field, value: 1, validTo: '2020-01-01', sourceReference: 'source_document:t#1' }); await approveItem(s.o.actor, r.inboxId!, 'general'); };
    await old('terms');
    expect((await s.go('/memory?show=archived')).text).not.toContain('terms');
    expect((await s.go('/memory')).text).toContain('Expired'); // still listed, labelled
    expect((await s.go('/memory/tidy', { body: { days: '' } })).res.headers.get('location')).toBe('/memory?ok=mem.tidied');
    page = (await s.go('/inbox')).text;
    expect(page).toContain('Archive it');
    expect(page).not.toContain('Archive them all'); // one card: nothing to batch
    await old('delivery');
    await s.go('/memory/tidy', { body: { days: '' } });
    page = (await s.go('/inbox')).text;
    expect(page).toContain('Archive them all');
    expect((await s.go('/memory/tidy', { body: { days: '0' } })).res.status).toBe(400); // a bad number is said in plain words
    expect((await s.go('/inbox/tidy/archive-all', { method: 'POST' })).res.headers.get('location')).toBe('/inbox?ok=inbox.mem.done');
    page = (await s.go('/memory?show=archived')).text;
    expect(page).toContain('terms');
    expect(page).toContain('delivery');
    expect(page).not.toMatch(/<script|\{"|undefined|\[object/);
  } finally { s.server.close(); }
});

test('the library lists an open conflict with trust labels', async () => {
  const s = await boot();
  try {
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
    const fact = (value: number) => ({ type: 'fact' as const, entityKey: 'supplier-a/item-1', field: 'price', value, currency: 'USD', sourceReference: 'source_document:test#line 1' });
    const jev: Jev = allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice('money', 0.95) } }) } });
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
    expect((await s.go('/memory')).text).toContain('<option value="admin_only" selected>'); // the privacy setting lives in Memory and privacy now
    expect((await s.go('/settings')).text).not.toContain('Who may decide memory items');
    page = (await s.go('/settings')).text;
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
    expect((await s.go('/business/agents/builder/pause', { method: 'POST' })).res.status).toBe(400);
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
    const jev: Jev = allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice('general', 0.95) } }) } });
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

test('every message starts or continues a session; each session keeps its own messages and lists the agents that took part', async () => {
  const s = await boot();
  try {
    const orders = await s.chat('Where is order 12 up to?');
    const launch = await s.chat('Draft a launch note for marketing');
    expect([orders, launch].every((u) => /^\/chat\/t\/[0-9a-f-]{36}$/.test(u))).toBe(true);
    expect(orders).not.toBe(launch);
    const ordersPage = (await s.go(orders)).text, launchPage = (await s.go(launch)).text;
    expect(ordersPage).toContain('Where is order 12 up to?');
    expect(ordersPage).toContain('From the Builder');
    expect(ordersPage).not.toContain('<p class="msg-text">Draft a launch note'); // (its title is in the side list, but not its messages)
    expect(launchPage).toContain('From the Marketing agent');
    expect(launchPage).not.toContain('<p class="msg-text">Where is order 12');
    expect(writer.calls.some((c) => c.includes('Draft a launch note'))).toBe(true);

    await s.go(`${orders}/send`, { body: { text: 'How are my margins looking?' } }); // another agent joins the same session
    const home = (await s.go('/chat')).text;
    expect(home).toContain('What would you like to do?');
    expect(home).toContain('action="/chat/start"');
    expect(home).toContain('Last active');
    expect(home.match(/href="\/chat\/t\//g)).toHaveLength(2);
    const row = home.split('<li>').find((x) => x.includes('Where is order 12'))!;
    expect(row.match(/class="adot a-\w+"/g)).toEqual(['class="adot a-builder"', 'class="adot a-admin"']); // the agents that took part, by name too
    expect(row).toContain('aria-label="the Builder"');
    expect(home).not.toContain('View all chats'); // only two sessions
    expect(home).not.toMatch(/name="agent"|<select/); // nobody picks an agent

    expect((await s.go('/chat/t/00000000-0000-4000-8000-000000000000')).res.headers.get('location')).toBe('/chat'); // unknown session
    expect((await s.go('/chat/start', { body: { text: '  ' } })).res.status).toBe(400);
    expect((await s.go('/chat/new', { body: { title: 'x', agent: 'builder' } })).res.status).toBe(404); // the old pinned-agent route is gone
    expect((await s.go('/chat/send', { body: { text: 'x' } })).res.status).toBe(404);
    expect((await s.go('/chat/choose', { body: { agent: 'builder' } })).res.status).toBe(404);
    expect(await s.db.query(`SELECT 1 FROM chat_threads WHERE title = ''`)).toBeTruthy();
  } finally { s.server.close(); }
});

test('the landing page shows six recent sessions, newest first, with View all; the full list is a scrollable page of every session', async () => {
  const s = await boot();
  try {
    const paths: string[] = [];
    for (let i = 1; i <= 8; i++) paths.push(await s.chat(`Where is order ${i} up to?`));
    const home = (await s.go('/chat')).text;
    expect(home.match(/href="\/chat\/t\//g)).toHaveLength(6);
    expect(home).toContain('href="/chat/all"');
    expect(home.indexOf('order 8')).toBeLessThan(home.indexOf('order 3')); // newest first
    expect(home).not.toContain('order 2 up to'); // older ones only on the full page
    const all = (await s.go('/chat/all')).text;
    expect(all.match(/href="\/chat\/t\//g)).toHaveLength(8);
    expect(all).toContain('class="list scroll"');
    for (const p of paths) expect(all).toContain(`href="${p}"`);
    expect(all).toContain('aria-label="the Builder"'); // the legend names all seven helpers
    expect(all.match(/<span class="adot a-\w+"[^>]*><\/span> the /g)).toHaveLength(6);
    expect((await s.go('/chat/all')).text).toContain('Back to chat');
  } finally { s.server.close(); }
});

test('research is only said to have started if it did: with no helper team connected nothing is queued and the reply says so', async () => {
  const s = await boot();
  try {
    const t = await s.chat('Look into bulk pricing for widgets');
    const page = (await s.go(t)).text;
    expect(page).toContain('Research is not connected in this setup, so nothing was started.');
    expect(page).not.toContain('I have started looking into');
    expect(await s.o.actor.dal.find('research_jobs')).toHaveLength(0);
  } finally { s.server.close(); }
});

test('a paused agent does not answer in chat, and the research agent starts a job from a conversation', async () => {
  const s = await boot({ team: { brain: async () => ({ content: 'no report', toolCalls: [] }), st: storage(), jev: jevStub() } });
  try {
    const t = await s.chat('Look into bulk pricing for widgets');
    expect((await s.go(t)).text).toContain('I have started looking into');
    expect(await s.o.actor.dal.find('research_jobs')).toHaveLength(1);

    const ops = await s.chat('Where is order 12 up to?');
    const answered = (await s.o.actor.dal.find('agent_outputs', { agent: 'builder' })).length; // the first question was answered
    await s.go('/business/agents/builder/pause', { body: {} });
    const r = await s.go(`${ops}/send`, { body: { text: 'Where is order 13 up to?' } });
    expect(r.res.status).toBe(400);
    expect(r.text).toContain('paused');
    expect(await s.o.actor.dal.find('agent_outputs', { agent: 'builder' })).toHaveLength(answered); // nothing new while paused
  } finally { s.server.close(); }
});

test('Business > Memory: search and filter, an admin marks a document checked, anyone can send a fix', async () => {
  const s = await boot();
  try {
    const f = new FormData(); f.set('file', new File([new Uint8Array(fixture('pasted.txt'))], 'pasted.txt', { type: 'text/plain' }));
    await s.go(`${await s.chat('Here is a document')}/upload`, { body: f });
    const [doc] = await listItems(s.o.actor, { type: 'document' });
    const jev: Jev = allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice('general', 0.95) } }) } });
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

test('Memory and privacy is a page of Settings, and the old Business address forwards to it', async () => {
  const s = await boot();
  try {
    expect((await s.go('/business/memory')).res.headers.get('location')).toBe('/memory');
    const memory = (await s.go('/memory')).text;
    expect(memory).toContain('aria-current="page">Settings'); // a page of Settings, not a tab
    for (const other of ['Inbox', 'Chat', 'Settings']) expect(memory).toContain(`>${other}</a>`);
    expect((await s.go('/settings')).text).toContain('href="/memory"');
  } finally { s.server.close(); }
});

const piece = (n: number): Definition => ({
  name: 'Client enquiry to quote', summary: 'How an enquiry becomes a quote.',
  trigger: { type: 'new_email', label: 'A client sends an enquiry' },
  steps: [
    { id: 'read', type: 'extract', label: 'Read the enquiry' },
    ...(n > 1 ? [{ id: 'price', type: 'lookup' as const, label: 'Check the supplier price' }] : []),
    ...(n > 2 ? [{ id: 'ok', type: 'request_approval' as const, label: 'You approve the quote' }] : []),
  ],
});

test('Rules: a Builder chat builds one workflow a message at a time, and it is only a draft until Business asks and the admin approves', async () => {
  const d = drafter([{ definition: piece(1) }, { definition: piece(2) }, { definition: piece(3) }]);
  const s = await boot({ drafter: d });
  try {
    const path = await s.chat('First, in a workflow, a client sends an enquiry');
    const text = async () => (await s.go(path)).text;
    let page = await text();
    expect(page).toContain('Started the workflow');
    expect(page).toContain('open Business to read the plan');
    expect(d.calls[0]).toMatchObject({ stepwise: true, mayAsk: false, sendOff: true }); // building, never asking questions

    await s.go(`${path}/send`, { body: { text: 'Then the workflow checks the supplier price' } });
    page = await text();
    expect(page).toContain('Added: Check the supplier price');
    expect(d.calls[1].current?.steps.map((x) => x.id)).toEqual(['read']); // each message builds on what is there
    await s.go(`${path}/send`, { body: { text: 'Then in the workflow I approve the quote' } });
    expect(d.calls[2].current?.steps.map((x) => x.id)).toEqual(['read', 'price']);

    // one workflow, still a draft: nothing is live and nothing ran for real
    const dal = s.o.actor.dal;
    expect((await dal.find<{ name: string }>('workflows')).filter((w) => !/ agent$/i.test(w.name))).toHaveLength(1);
    page = (await s.go('/business')).text;
    expect(page).toContain('Not turned on yet.');
    const [, wfId, versionId] = page.match(/workflows\/([0-9a-f-]{36})\/activate"[^>]*><input type="hidden" name="version" value="([0-9a-f-]{36})"/)!;
    expect((await s.go(`/business/workflows/${wfId}/activate`, { body: { version: versionId } })).res.headers.get('location')).toBe('/business?ok=wf.turnedOn');
    expect((await s.go('/business')).text).toContain('Live in practice mode');
    expect(page).not.toMatch(/\{"|undefined|\[object|"type"/);
    expect(JSON.stringify(await dal.find('chat_threads'))).not.toContain('Main workflow'); // there is no special conversation
  } finally { s.server.close(); }
});

test('Rules: an employee sees what is live but has no way to change it', async () => {
  const s = await boot({ drafter: drafter([{ definition: piece(2) }]) });
  try {
    await s.chat('A workflow where a client sends an enquiry, then we check the price');
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
    const { operationsBody, operationsView } = await import('../web/operations.ts');
    const c = { lang: 'en' as const, path: '/operations' };

    let view = await operationsView(emp);
    expect(view.admin).toBe(false);
    expect(view.subs).toEqual([]); // a draft is not shown to them
    const html = (await s.go('/business')).text;
    const [, wfId, versionId] = html.match(/workflows\/([0-9a-f-]{36})\/activate"[^>]*><input type="hidden" name="version" value="([0-9a-f-]{36})"/)!;
    await s.go(`/business/workflows/${wfId}/activate`, { body: { version: versionId } });

    view = await operationsView(emp);
    expect(view.subs).toEqual([]); // live, but not assigned to them
    await assign(s.o.actor, e.profileId, 'workflow', wfId);
    view = await operationsView(emp);
    const page = operationsBody(c, view);
    expect(page).toContain('Read the enquiry');
    for (const hidden of ['Describe a new rule', '/chat', '/operations/live', '/operations/send']) expect(page).not.toContain(hidden);
    expect(operationsBody(c, { ...view, admin: true })).toContain('Describe a new rule or change one, in a chat');
  } finally { s.server.close(); }
});

test('Business: running workflows are listed, and the page updates itself under a policy that allows only its own script', async () => {
  const sub: Definition = { ...def(), name: 'Weekly stock reminder', trigger: { type: 'schedule', label: 'Every Monday morning' }, steps: [{ id: 'a1', type: 'notify', label: 'Remind the team to count stock' }] };
  const s = await boot({ drafter: drafter([{ definition: sub }]) });
  try {
    expect((await s.go('/business')).text).toContain('No other workflows are running.');
    await s.chat('Make a workflow that reminds us weekly');
    const dal = s.o.actor.dal;
    const other = (await dal.find<{ id: string; name: string }>('workflows')).find((w) => w.name === 'Weekly stock reminder')!;
    const [v] = await dal.find<{ id: string }>('workflow_versions', { workflow_id: other.id });
    expect((await s.go('/business')).text).toContain('No other workflows are running.'); // a draft is not running
    await approve(s.o.actor, await requestWorkflowActivation(s.o.actor, v.id));
    const res = await s.go('/business');
    expect(res.text).toContain('Weekly stock reminder');
    expect(res.text).toContain('Remind the team to count stock');
    expect(res.text).not.toMatch(/\{"|undefined|\[object|"type"/);

    const { LIVE_CSP_HASH, LIVE_SCRIPT } = await import('../web/operations.ts');
    expect(res.text.match(/<script>/g)).toHaveLength(1);
    expect(res.text).toContain(LIVE_SCRIPT);
    expect(res.res.headers.get('content-security-policy')).toContain(`script-src ${LIVE_CSP_HASH}; connect-src 'self'`);
    for (const other of ['/memory', '/settings']) expect((await s.go(other)).res.headers.get('content-security-policy')).not.toContain('script-src'); // these pages stay script-free
    for (const live of ['/chat', '/inbox']) expect((await s.go(live)).res.headers.get('content-security-policy')).toMatch(/script-src 'sha256-[^;]+'; connect-src 'self'$/); // the live-update script only, by its hash
  } finally { s.server.close(); }
});

test('Memory and privacy: an admin sets the rules and uploads files for approval; an employee only sees a note; an upload gets the same reply whether or not it was kept out', async () => {
  // Jev stand-in: a file or value with BANK- in it is a bank detail; everything else is allowed.
  const privacyJev: Jev = { threshold: 0.7, client: { async call(state, qs) {
    const q = qs.q as JevQuestion, keys = q.type === 'choice' ? Object.keys(q.criteria) : [];
    const choice = keys.includes('allowed') ? (/BANK-/.test(JSON.stringify(state)) ? 'bank' : 'allowed') : keys.includes('money') ? 'general' : keys[0];
    return { model: 'jev-test-1', answers: { q: { type: 'choice', choice, confidence: 0.95 } } };
  } } };
  const s = await boot({ jev: privacyJev });
  try {
    let page = (await s.go('/memory')).text;
    for (const text of ['Always kept out', 'Illegal drugs', 'Confidential information', 'Your own rules', 'action="/memory/privacy/rules"']) expect(page).toContain(text);
    for (const gone of ['Add a file to company memory', 'action="/memory/upload"', 'type="file"']) expect(page).not.toContain(gone); // memory is not filled by uploading here

    expect((await s.go('/memory/privacy/rules', { body: { rule: 'anything about the owner family' } })).res.headers.get('location')).toBe('/memory?ok=priv.ruleAdded');
    page = (await s.go('/memory?ok=priv.ruleAdded')).text;
    expect(page).toContain('anything about the owner family');
    expect(page).toContain('Rule added.');
    const ruleId = page.match(/rules\/([0-9a-f-]{36})\/remove/)![1];
    expect((await s.go('/memory/privacy/rules', { body: { rule: ' ' } })).res.status).toBe(400);
    expect((await s.go(`/memory/privacy/rules/${ruleId}/remove`, { method: 'POST' })).res.headers.get('location')).toBe('/memory?ok=priv.ruleRemoved');
    expect((await s.go('/memory')).text).not.toContain('anything about the owner family');

    await s.go('/memory/privacy/categories', { body: { on: ['bank', 'address'] } }); // the other three are switched off
    page = (await s.go('/memory')).text;
    expect(page).toMatch(/name="on" value="bank" checked/);
    expect(page).not.toMatch(/name="on" value="phone" checked/);
    expect(page).not.toMatch(/name="on" value="(drugs|sexual)"/); // the always-on ones are not in the form at all
    expect(await actions(s)).toContain('privacy.rule_added');

    expect((await s.go('/memory/upload', { method: 'POST' })).res.status).toBe(404); // the route is gone
    // the only place for a file is a session chat; the privacy check still applies there, with the same reply either way
    const thread = (await s.go('/chat/start', { body: { text: 'hello' } })).res.headers.get('location')!;
    const upload = (name: string, body: string) => { const f = new FormData(); f.set('file', new File([body], name, { type: 'text/plain' })); return s.go(`${thread}/upload`, { body: f }); };
    const good = await upload('price-list.txt', 'hello');
    const bad = await upload('BANK-details.txt', 'BANK-1 2 3');
    expect(good.text).toContain('price-list.txt');
    expect(bad.res.status).toBe(good.res.status);
    expect(bad.text.replace('BANK-details.txt', 'price-list.txt')).toBe(good.text); // the same words whatever the privacy check decided
    expect((await s.go('/inbox')).text).not.toContain('BANK-details');
    expect((await s.go('/memory')).text).not.toContain('BANK-details');

    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    page = (await s.go('/memory')).text;
    expect(page).toContain('Your admin decides what the business memory keeps out.');
    expect(page).not.toContain('Always kept out');
    expect((await s.go('/memory/privacy/rules', { body: { rule: 'x' } })).res.status).toBe(400);
    expect((await s.go('/memory/privacy/categories', { body: { on: [] } })).res.status).toBe(400);
    void e;
  } finally { s.server.close(); }
});

test('a session looks like a chat: chats on the left, bubbles in the middle with the agent as a small icon, a box at the bottom with attach, voice and send', async () => {
  const s = await boot();
  try {
    const path = await s.chat('Make a workflow that checks supplier prices');
    await s.chat('How are my margins looking?'); // a second session for the list
    let page = (await s.go(path)).text;
    expect(page).toContain('class="chat-shell"');
    expect(page).toContain('class="chat-side"');
    expect(page).toContain('New chat');
    expect(page.match(/class="side-list"/g)).toHaveLength(1);
    expect(page.match(/<a href="\/chat\/t\/[0-9a-f-]{36}"/g)).toHaveLength(2); // both chats are listed; the open one is marked below
    expect(page).toMatch(/<a href="\/chat\/t\/[0-9a-f-]{36}" aria-current="page"><span class="side-title">Make a workflow/);
    expect(page).toContain('<li class="b user">'); // my message in a bubble, with who took it
    expect(page).toContain('Handled by the Builder');
    expect(page).toMatch(/<li class="b agent"><span class="avatar a-builder" role="img" aria-label="the Builder"[^>]*><svg/); // the agent as an icon, named
    expect(page).toContain('action="' + path + '/send" enctype="multipart/form-data"'); // text, a file, or both
    expect(page).toContain('name="file"');
    expect(page).toContain('name="text"');
    expect(page).toMatch(/<button type="button" class="iconbtn mic" disabled aria-disabled="true" title="Voice input is not available yet"/); // no key set: honestly off
    expect(page.match(/<script/g)).toHaveLength(2); // the message box's own script and the live-update script, nothing else
    const { COMPOSER_SCRIPT, COMPOSER_CSP_HASH } = await import('../web/composer.ts');
    expect(page).toContain(COMPOSER_SCRIPT);
    const { PUSH_CSP_HASH } = await import('../web/live.ts');
    expect((await s.go(path)).res.headers.get('content-security-policy')).toContain(`script-src ${COMPOSER_CSP_HASH} ${PUSH_CSP_HASH}; connect-src 'self'`);
    expect((await s.go('/chat')).res.headers.get('content-security-policy')).toContain(`script-src ${PUSH_CSP_HASH}; connect-src 'self'`); // the landing page: the live-update script only
    expect(page).not.toMatch(/name="agent"|<select/);

    // The box sends a file with a message in one go.
    const f = new FormData(); f.set('text', 'Here is the list'); f.set('file', new File([new Uint8Array(fixture('pasted.txt'))], 'pasted.txt', { type: 'text/plain' }));
    const sent = await s.go(`${path}/send`, { body: f });
    expect(sent.res.headers.get('location')).toBe(`${path}?ok=chat.fileReceived`);
    page = (await s.go(`${path}?ok=chat.fileReceived`)).text;
    expect(page).toContain('File received.');
    expect(page).toContain('Here is the list');
    expect(await listItems(s.o.actor, { type: 'document' })).toHaveLength(1);

    const onlyFile = new FormData(); onlyFile.set('text', ''); onlyFile.set('file', new File(['x'], 'other.txt', { type: 'text/plain' }));
    expect((await s.go(`${path}/send`, { body: onlyFile })).res.headers.get('location')).toBe(`${path}?ok=chat.fileReceived`); // a file alone is fine
    const empty = new FormData(); empty.set('text', '');
    expect((await s.go(`${path}/send`, { body: empty })).res.status).toBe(400); // nothing to send
  } finally { s.server.close(); }
});

test('voice input: off without a key; with one, a recording becomes text in the box, nothing is sent or stored, and bad requests are refused', async () => {
  const s = await boot();
  const calls: { url: string; auth: string; model: string; size: number }[] = [];
  const realFetch = globalThis.fetch;
  try {
    const path = await s.chat('How are my margins looking?');
    const audio = (body: BodyInit, type = 'audio/webm;codecs=opus') => realFetch(`${s.base}/chat/transcribe`, { method: 'POST', headers: { 'content-type': type, cookie: Object.entries(s.jar).map(([k, v]) => `${k}=${v}`).join('; ') }, body });
    expect((await audio(new Uint8Array([1, 2, 3]))).status).toBe(400); // no key: not set up

    vi.stubEnv('STT_API_KEY', 'stt-key');
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/audio/transcriptions')) return realFetch(url, init);
      const f = init!.body as FormData;
      calls.push({ url: String(url), auth: String((init!.headers as Record<string, string>).authorization), model: String(f.get('model')), size: (f.get('file') as File).size });
      return new Response(JSON.stringify({ text: ' hello from my voice ' }), { status: 200 });
    });
    const page = (await s.go(path)).text;
    expect(page).toMatch(/<button type="button" class="iconbtn mic" aria-pressed="false" title="Record a voice message"/); // now on
    expect(page).not.toMatch(/class="iconbtn mic" disabled/);

    const ok = await audio(new Uint8Array([1, 2, 3, 4]));
    expect(await ok.json()).toEqual({ text: 'hello from my voice' });
    expect(calls).toEqual([{ url: 'https://api.groq.com/openai/v1/audio/transcriptions', auth: 'Bearer stt-key', model: 'whisper-large-v3-turbo', size: 4 }]);
    const entry = (await listAudit(s.o.actor.dal) as { action: string; after: Record<string, unknown> }[]).find((e) => e.action === 'chat.voice_transcribed')!;
    expect(entry.after).toEqual({ bytes: 4, host: 'api.groq.com' }); // size and host only, never the audio or the words
    expect(JSON.stringify(await listAudit(s.o.actor.dal))).not.toContain('hello from my voice');
    expect(await s.o.actor.dal.find('chat_messages')).toHaveLength(2); // the words went to the box only: nothing was sent to an agent

    expect((await audio(new Uint8Array([1]), 'text/plain')).status).toBe(400); // only recordings
    expect((await audio(new Uint8Array(0))).status).toBe(400);
    expect((await audio(new Uint8Array(5_000_001))).status).toBe(400); // too long
    const anon = await realFetch(`${s.base}/chat/transcribe`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'audio/webm' }, body: new Uint8Array([1]) });
    expect(anon.status).toBe(303); // signed out: to the login page
    expect(calls).toHaveLength(1); // none of those reached the provider

    vi.stubEnv('STT_BASE_URL', 'http://127.0.0.1:9/v1'); // a self-hosted server is just another base address
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => { if (String(url).includes('/audio/')) throw new Error('down'); return realFetch(url, init); });
    const down = await audio(new Uint8Array([1]));
    expect(down.status).toBe(400);
    expect((await down.json() as { error: string }).error).toContain('Nothing was saved');
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); s.server.close(); }
});

test('first day is lazy: an invite is one link, the link needs only a name and a password and signs the person in, and a used or wrong link says so', async () => {
  const s = await boot();
  try {
    const inv = await s.go('/settings/invite', { body: { email: 'new@x.test', role: 'employee' } });
    expect(inv.text).toContain('Send new@x.test this link.');
    const link = inv.text.match(/href="(http[^"]*\/join\?code=[^"]+)"/)![1].replace(/&amp;/g, '&');
    const path = new URL(link).pathname + new URL(link).search;
    const anon = (p: string, body?: Record<string, string>) => fetch(s.base + p, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body) });

    const page = await (await anon(path)).text();
    expect(page).toContain('Join your team');
    expect(page.match(/<input/g)).toHaveLength(4); // the hidden code, name, password and the consent tick: no email, no code to type
    const code = new URL(link).searchParams.get('code')!;
    expect((await anon('/join', { code, name: 'New', password: PW })).status).toBe(400); // the early-version notice must be ticked
    const joined = await anon('/join', { code, name: 'New', password: PW, consent: 'yes' });
    expect(joined.status).toBe(303);
    expect(joined.headers.get('location')).toBe('/inbox');
    const cookie = joined.headers.getSetCookie()[0].split(';')[0];
    expect((await fetch(s.base + '/inbox', { redirect: 'manual', headers: { cookie } })).status).toBe(200); // already signed in
    expect(await actions(s)).toContain('invitation.accepted');

    const again = await anon('/join', { code, name: 'New', password: PW, consent: 'yes' });
    expect(again.status).toBe(400); // works once
    expect(await again.text()).toContain('not valid, has been used, or has expired');
    expect((await anon('/join', { code: 'nope', name: 'X', password: PW, consent: 'yes' })).status).toBe(400);
  } finally { s.server.close(); }
});

test('first day is lazy: connecting email is an address and one click; the app-password way is folded and finds the mail server itself', async () => {
  expect([guessImapHost('a@gmail.com'), guessImapHost('a@Outlook.com'), guessImapHost('a@acme.example'), guessImapHost('nonsense')]).toEqual(['imap.gmail.com', 'outlook.office365.com', 'imap.acme.example', '']);
  const s = await boot();
  try {
    let page = (await s.go('/settings')).text;
    expect(page).toContain('Use a different way (app password)');
    expect(page).toMatch(/<details class="fold" open>/); // no Google or Microsoft sign-in set up, so the app-password form is the way and is open
    expect(page).toMatch(/<input name="host" autocomplete="off">/); // the server is optional

    vi.stubEnv('GOOGLE_CLIENT_ID', 'id'); vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret'); vi.stubEnv('OAUTH_REDIRECT_BASE_URL', 'http://127.0.0.1');
    page = (await s.go('/settings')).text;
    expect(page).toContain('<button class="primary" name="provider" value="google">Connect with Google</button>');
    expect(page).toMatch(/<details class="fold"><summary>Use a different way/); // now folded away
    expect(page).not.toContain('Set country, languages');
  } finally { vi.unstubAllEnvs(); s.server.close(); }
});

test('one tap approves every routine item; money, commitments and identity stay one by one, and your own items are left for someone else', async () => {
  const s = await boot();
  try {
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
    const tier = (t: string) => allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice(t, 0.95) } }) } });
    const add = (who: typeof emp, field: string, t: string) => addItem(who, tier(t), { type: 'fact', entityKey: 'supplier-a', field, value: field, sourceReference: 'source_document:t#1' });
    await add(emp, 'colour', 'general'); await add(emp, 'size', 'general'); await add(emp, 'weight', 'general');
    await add(emp, 'price', 'money'); await add(s.o.actor, 'mine', 'general');
    let page = (await s.go('/inbox')).text;
    expect(page).toContain('4 routine items are waiting.');
    expect(page).toContain('action="/inbox/memory/approve-routine"');
    expect((await s.go('/inbox/memory/approve-routine', { method: 'POST' })).res.headers.get('location')).toBe('/inbox?ok=inbox.mem.done');
    const items = await s.o.actor.dal.find<{ field: string; status: string }>('memory_items');
    const status = Object.fromEntries(items.map((i) => [i.field, i.status]));
    expect(status).toEqual({ colour: 'current', size: 'current', weight: 'current', price: 'proposed', mine: 'current' }); // the money item waits for its own look
    page = (await s.go('/inbox')).text;
    expect(page).not.toContain('routine items are waiting');
    expect(page).toContain('price of supplier-a'.length ? 'Add price of supplier-a' : ''); // still there, on its own

    // An employee's one tap leaves their own items alone (they may not decide them).
    await add(emp, 'a', 'general'); await add(emp, 'b', 'general');
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    await s.go('/inbox/memory/approve-routine', { method: 'POST' });
    expect((await s.o.actor.dal.find<{ field: string; status: string }>('memory_items')).filter((i) => ['a', 'b'].includes(i.field)).map((i) => i.status)).toEqual(['proposed', 'proposed']);
  } finally { s.server.close(); }
});

test('Inbox items have tick boxes: only the ticked ones are approved, in one go', async () => {
  const s = await boot();
  try {
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
    const jev = allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice('general', 0.95) } }) } });
    for (const f of ['one', 'two', 'three']) await addItem(emp, jev, { type: 'fact', entityKey: 'event:x', field: f, value: f, sourceReference: 'calendar_event:google:c/' + f });
    expect((await s.go('/inbox?one=1')).text).not.toContain('form="memsel"'); // one card at a time has nothing to tick
    const page = (await s.go('/inbox?all=1')).text;
    expect(page.match(/form="memsel"/g)).toHaveLength(3);
    expect(page).toContain('action="/inbox/memory/approve-selected"');
    const rows = await s.o.actor.dal.find<{ id: string; memory_item_id: string }>('inbox_items', { kind: 'memory_approval', status: 'open' });
    const items = await s.o.actor.dal.find<{ id: string; field: string }>('memory_items');
    const pick = rows.filter((r) => ['one', 'two'].includes(items.find((i) => i.id === r.memory_item_id)!.field)).map((r) => r.id);
    expect((await s.go('/inbox/memory/approve-selected', { body: { id: pick } })).res.headers.get('location')).toBe('/inbox?ok=inbox.mem.done');
    const status = Object.fromEntries((await s.o.actor.dal.find<{ field: string; status: string }>('memory_items')).map((i) => [i.field, i.status]));
    expect(status).toEqual({ one: 'current', two: 'current', three: 'proposed' });
  } finally { s.server.close(); }
});

test("the Inbox opens with what is on today: this person's action items from meetings, the ones nobody owns, and buttons to finish or take them", async () => {
  const s = await boot();
  try {
    const doc = randomUUID(), today = new Date().toISOString().slice(0, 10);
    const add = (task: string, owner: string | null, due: string | null) => s.o.actor.dal.insert('meeting_actions', { id: randomUUID(), document_id: doc, task, owner_profile_id: owner, due_on: due, source_lines: 'line 3' });
    await add('Send the order form', s.o.actor.profileId, today);
    await add('Book the courier', null, null);
    let page = (await s.go('/inbox')).text;
    expect(page).toMatch(/Today, \d{4}-\d{2}-\d{2}/);
    expect(page).toContain('Send the order form');
    expect(page).toContain('Book the courier');
    expect(page).toContain('Nobody owns these yet');
    expect(page).toContain('No calendar is connected');
    const [mine] = await s.o.actor.dal.find<{ id: string }>('meeting_actions', { task: 'Send the order form' });
    const [free] = await s.o.actor.dal.find<{ id: string }>('meeting_actions', { task: 'Book the courier' });
    expect((await s.go(`/inbox/action/${free.id}/take`, { method: 'POST' })).res.headers.get('location')).toBe('/inbox');
    expect((await s.go(`/inbox/action/${mine.id}/done`, { method: 'POST' })).res.headers.get('location')).toBe('/inbox');
    page = (await s.go('/inbox')).text;
    expect(page).not.toContain('Send the order form'); // finished
    expect((await s.o.actor.dal.find<{ owner_profile_id: string }>('meeting_actions', { id: free.id }))[0].owner_profile_id).toBe(s.o.actor.profileId);
    expect((await s.go(`/inbox/action/${mine.id}/done`, { method: 'POST' })).res.status).toBe(400); // already done
  } finally { s.server.close(); }
});

test('a task shows in the Inbox with what was prepared, finishes with a note or a file, and the Business page counts tasks quietly', async () => {
  const s = await boot();
  try {
    const { createWorkflow, approve } = await import('../approvals/approvals.ts');
    const eng = await import('../workflows/engine.ts');
    const wf = await createWorkflow(s.o.actor, 'W');
    const d = { name: 'Answer requests', summary: 'Read a request, send a reply, work out totals.', trigger: { type: 'new_email', label: 'A request arrives' }, steps: [
      { id: 's1', type: 'extract', label: 'Read the request' }, { id: 's2', type: 'draft', label: 'Send the reply', execution: 'assisted', evidence: ['reply_email'] }, { id: 's3', type: 'compute', label: 'Work out the totals' }] };
    const r = await eng.createDraft(s.o.actor.dal, wf, d, 'agent:builder');
    await eng.sandboxRun(s.o.actor.dal, r.versionId!);
    await approve(s.o.actor, await eng.requestWorkflowActivation(s.o.actor, r.versionId!));
    await eng.setDryRun(s.o.actor, wf, false);
    const run = await eng.startRun(s.o.actor.dal, wf, { type: 'new_email', thread_key: '<t@m.test>' } as { type: string }, { extract: async () => ({ output: 'request read' }), compute: async () => ({}) });
    expect(run.status).toBe('waiting_person');

    let page = (await s.go('/inbox')).text;
    for (const text of ['Prepared for you, you finish it', 'Ready for you:', 'request read', 'Send the reply', 'What shows it is done: a reply you send.', 'Admin options']) expect(page).toContain(text);
    const id = page.match(/\/inbox\/task\/([0-9a-f-]{36})\/done/)![1];
    expect((await s.go('/business')).text).toContain('Tasks waiting: 1. Overdue: 0.');

    const form = (note: string) => { const f = new FormData(); f.set('note', note); return f; };
    const none = await s.go(`/inbox/task/${id}/done`, { body: form('') });
    expect(none.res.status).toBe(400);
    expect(none.text).toContain('Add a short note or a file');
    const done = await s.go(`/inbox/task/${id}/done`, { body: form('Sent the reply to the client this afternoon.') });
    expect(done.res.headers.get('location')).toBe('/inbox?ok=inbox.task.closed');
    page = (await s.go('/inbox?ok=inbox.task.closed')).text;
    expect(page).toContain('Done. The workflow carries on.');
    expect(page).not.toContain('Ready for you:');
    expect((await s.go('/business')).text).not.toContain('Tasks waiting');
    // The step is done and the run moved on. (The web app has no step executors yet, so the next step is stopped for a person: that is the existing rule for a step with no executor.)
    const [after] = await s.o.actor.dal.find<{ steps: { id: string; status: string }[] }>('runs', { id: run.runId });
    expect(after.steps.find((x) => x.id === 's2')?.status).toBe('done');
  } finally { s.server.close(); }
});

test('a one-tap link works on the web without signing in: opening it shows what it does, the button does it once, and a used or odd link says so', async () => {
  const s = await boot();
  try {
    const { digestFor } = await import('../web/digest.ts');
    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const emp = await (await import('../accounts/accounts.ts')).authenticate(s.db, e.token);
    const jev = allowPrivacy({ threshold: 0.7, client: { call: async () => ({ model: 'jev-test-1', answers: { q: choice('general', 0.95) } }) } });
    for (const f of ['colour', 'size']) await addItem(s.o.actor, jev, { type: 'fact', entityKey: 'supplier-a', field: f, value: f, sourceReference: 'source_document:t#1' });
    const url = (await digestFor(emp, s.base)).find((l) => l.tap)!.url;
    const path = new URL(url).pathname;
    const anon = (p: string, post = false) => fetch(s.base + p, { method: post ? 'POST' : 'GET', redirect: 'manual' });
    const status = async () => (await s.o.actor.dal.find<{ status: string }>('memory_items')).map((i) => i.status);

    const page = await (await anon(path)).text();
    expect(page).toContain('Approve the routine items waiting for you');
    expect(page).toContain('Yes, do it');
    expect(page).toContain('works once');
    expect(await status()).toEqual(['proposed', 'proposed']); // opening changed nothing
    const done = await anon(path, true);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain('Done');
    expect(await status()).toEqual(['current', 'current']);
    const again = await anon(path, true);
    expect(again.status).toBe(400);
    expect(await again.text()).toContain('not valid, has been used, or has expired');
    expect((await anon('/t/not-a-link')).status).toBe(400);
  } finally { s.server.close(); }
});

test('practice mode ends with one tap by an admin and can be switched back; an employee cannot; the match so far is shown beside the button', async () => {
  const s = await boot();
  try {
    const { createWorkflow } = await import('../approvals/approvals.ts');
    const eng = await import('../workflows/engine.ts');
    const wf = await createWorkflow(s.o.actor, 'W');
    const d = { name: 'Answer requests', summary: 'Read a request.', trigger: { type: 'new_email', label: 'A request arrives' }, steps: [{ id: 's1', type: 'extract', label: 'Read the request' }] };
    const r = await eng.createDraft(s.o.actor.dal, wf, d, 'agent:builder');
    await eng.sandboxRun(s.o.actor.dal, r.versionId!);
    const turned = await s.go(`/business/workflows/${wf}/activate`, { body: { version: r.versionId! } });
    expect(turned.res.headers.get('location')).toBe('/business?ok=wf.turnedOn');
    const dry = async () => (await s.o.actor.dal.find<{ dry_run: boolean }>('workflows', { id: wf }))[0].dry_run;
    expect(await dry()).toBe(true);
    expect((await s.go('/business')).text).toContain(`action="/business/workflows/${wf}/real"`);
    expect((await s.go('/business')).text).toContain('Let it run for real');

    const e = await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    const empJar = { ...s.jar };
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    expect((await s.go(`/business/workflows/${wf}/real`, { method: 'POST' })).res.status).toBe(400); // admins only
    expect((await s.go('/business')).text).not.toContain('Let it run for real');
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    Object.assign(s.jar, empJar);
    void e;

    expect((await s.go(`/business/workflows/${wf}/real`, { method: 'POST' })).res.headers.get('location')).toBe('/business?ok=wf.nowReal');
    expect(await dry()).toBe(false);
    expect((await s.go('/business')).text).toContain('Back to practice mode');
    expect((await s.go(`/business/workflows/${wf}/practice`, { method: 'POST' })).res.headers.get('location')).toBe('/business?ok=wf.nowPractice');
    expect(await dry()).toBe(true);
    expect(await actions(s)).toContain('workflow.dry_run_changed');
  } finally { s.server.close(); }
});

test('the business is set up from the mail with one tap, nobody has to type a description; and an invitation is emailed too when a mail server is set', async () => {
  const sent: { to: string; subject: string; text: string }[] = [];
  const s = await boot({ sender: { send: async (m) => { sent.push(m); } } });
  try {
    const page = (await s.go('/business')).text;
    expect(page).toContain('Set it up from my mail');
    expect(page).toContain('Or describe the business yourself');
    expect((await s.go('/business/setup', { body: {} })).res.headers.get('location')).toBe('/business?ok=diagram.made'); // no text typed
    expect((await s.go('/business')).text).not.toContain('Set it up from my mail');

    const inv = await s.go('/settings/invite', { body: { email: 'new@x.test', role: 'employee' } });
    expect(inv.text).toContain('We also emailed this link to new@x.test.');
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('new@x.test');
    expect(sent[0].text).toMatch(/\/join\?code=/);
    expect(JSON.stringify(await listAudit(s.o.actor.dal))).not.toContain('/join?code'); // the link is not in the log
    const none = await boot();
    try { expect((await none.go('/settings/invite', { body: { email: 'x@y.test', role: 'employee' } })).text).not.toContain('We also emailed'); } finally { none.server.close(); }
  } finally { s.server.close(); }
});

test('spend is in plain sight: an admin sees the automatic work of the day and sets its limit, an employee sees neither, and a support address shows in the footer when set', async () => {
  const s = await boot();
  try {
    let biz = (await s.go('/business')).text;
    expect(biz).toContain('Automatic work today: 0 of 300 model calls. 0 of them were on work that stopped.');
    expect((await s.go('/settings/limit', { body: { limit: '5' } })).res.headers.get('location')).toBe('/settings?ok=settings.saved');
    expect((await s.go('/settings/limit', { body: { limit: '0' } })).res.status).toBe(400);
    expect((await s.go('/settings')).text).toContain('name="limit" type="number" min="1" step="1" value="5"');
    biz = (await s.go('/business')).text;
    expect(biz).toContain('Automatic work today: 0 of 5 model calls.');
    expect(await actions(s)).toContain('org.updated');

    vi.stubEnv('SUPPORT_EMAIL', 'help@example.test');
    expect((await s.go('/inbox')).text).toContain('Need help? Write to help@example.test.');
    vi.unstubAllEnvs();
    expect((await s.go('/inbox')).text).not.toContain('Need help?');

    await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    expect((await s.go('/business')).text).not.toContain('Automatic work today');
    expect((await s.go('/settings/limit', { body: { limit: '9999' } })).res.status).toBe(400);
  } finally { vi.unstubAllEnvs(); s.server.close(); }
});

test('the Inbox loop is short: a count in the tab title and on the tab, one-line cards, a closing state with what got done, the next getting-started step, and a phone-installable manifest', async () => {
  const s = await boot();
  try {
    const { createApproval, createWorkflow } = await import('../approvals/approvals.ts');
    const { appendAudit } = await import('../audit/audit.ts');
    // Nothing waiting: a result, not an error. The recorded work of the day is listed; an admin is led to the next step.
    await appendAudit(s.o.actor.dal, { actor: 'agent:ops', action: 'mailbox.message_ingested', entity: 'x:1' });
    await appendAudit(s.o.actor.dal, { actor: 'agent:ops', action: 'mailbox.message_ingested', entity: 'x:2' });
    let page = (await s.go('/inbox')).text;
    expect(page).toMatch(/You(&#39;|')re done for today./);
    expect(page).toContain('2 emails read');
    expect(page).toContain('Getting started: 1 of 5 done');
    expect(page).toContain('href="/settings"'); // the mailbox is the next step
    expect(page).not.toMatch(/<title>\(/);

    // One thing waiting: the number is in the title and on the Inbox tab, on every page; the card is one sentence and two buttons.
    const wf = await createWorkflow(s.o.actor, 'Check');
    const proposal = { change: 'Move item A to the new list. Nothing else changes.', before: { a: 1 }, after: { b: 2 }, source: { type: 'x', ref: 'x:1', link: '/inbox' }, confidence: { score: 0.95, reason: 'r' }, suggested_action: 'approve' as const };
    const mk = (step: string, stepType: 'update_record' | 'send') => createApproval(s.o.actor.dal, { workflowId: wf, step, stepType, createdBy: 'agent:builder', proposal });
    await mk('s1', 'update_record');
    page = (await s.go('/inbox')).text;
    expect(page).toMatch(/<title>\(1\) Inbox/);
    expect(page).toContain('<span class="count"');
    expect(page).toContain('1 waiting for you');
    expect(page.indexOf('formaction="/approvals/')).toBeLessThan(page.indexOf('<details><summary>Details, note and edit'));
    expect((await s.go('/business')).text).toMatch(/<title>\(1\) Helpers and rules/);

    // Bulk over HTTP: only the safe ones are approved; a send is left for its own look.
    const ids = async () => (await s.o.actor.dal.find<{ id: string; status: string; step: string }>('approvals'));
    await mk('s1', 'update_record'); await mk('s9', 'send');
    const all = await ids();
    const body = new URLSearchParams(); all.forEach((x) => body.append('id', x.id));
    const r = await fetch(`${s.base}/approvals/approve-group`, { method: 'POST', redirect: 'manual', body, headers: { cookie: Object.entries(s.jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
    expect(r.headers.get('location')).toBe('/inbox?ok=inbox.groupDone&n=2');
    expect((await ids()).filter((x) => x.status === 'approved').length).toBe(2);
    expect((await ids()).find((x) => x.step === 's9')!.status).toBe('pending');

    // Installable, and reachable without signing in.
    const m = await fetch(`${s.base}/manifest.webmanifest`);
    expect(await m.json()).toMatchObject({ start_url: '/inbox', display: 'standalone' });
    expect((await fetch(`${s.base}/icon.svg`)).headers.get('content-type')).toBe('image/svg+xml');
    expect((await s.go('/inbox')).res.headers.get('content-security-policy')).toContain("manifest-src 'self'");
  } finally { s.server.close(); }
});

test('the Inbox shows one card at a time: "Not now" moves on without deciding, "Show all" lists them, and an error shows everything', async () => {
  const s = await boot();
  try {
    const { createApproval, createWorkflow } = await import('../approvals/approvals.ts');
    const wf = await createWorkflow(s.o.actor, 'Check');
    const proposal = (change: string) => ({ change, before: { a: 1 }, after: { b: 2 }, source: { type: 'x', ref: 'x:1', link: '/inbox' }, confidence: { score: 0.5, reason: 'r' }, suggested_action: 'approve' as const });
    for (const [i, by] of ['agent:builder', 'agent:sales'].entries()) await createApproval(s.o.actor.dal, { workflowId: wf, step: `s${i}`, stepType: 'compare', createdBy: by, proposal: proposal(`Change number ${i}.`) });
    const one = (await s.go('/inbox?one=1')).text, two = (await s.go('/inbox?at=1')).text;
    expect(one).toContain('Card 1 of 2'); expect(two).toContain('Card 2 of 2');
    expect(one.match(/class="card"/g)).toHaveLength(1 + 1); /* the card, and the getting-started card above it */
    expect(one).not.toBe(two);
    expect((await s.go('/inbox?at=2')).text).toContain('Card 1 of 2'); // wraps round
    expect((await s.go('/inbox?all=1')).text.match(/class="card"/g)).toHaveLength(2 + 1); // both, and the getting-started card
    expect((await s.o.actor.dal.find<{ status: string }>('approvals')).every((x) => x.status === 'pending')).toBe(true); // "Not now" decided nothing
  } finally { s.server.close(); }
});

test('an admin can take everything away in one file; an employee cannot; secrets stay out and the download is recorded by count only', async () => {
  const s = await boot();
  try {
    await addItem(s.o.actor, allowPrivacy(jevStub()), { type: 'fact', entityKey: 'supplier-a', field: 'colour', value: 'blue', sourceReference: 'source_document:t#1' });
    await addMember(s.db, s.o.actor, 'e@x.test', 'employee');
    await s.signIn('a@x.test', totpNow(s.o.secret));
    expect((await s.go('/settings')).text).toContain('Download everything');
    const r = await s.go('/settings/export', { method: 'POST' });
    expect(r.res.headers.get('content-disposition')).toMatch(/^attachment; filename="export-\d{4}-\d{2}-\d{2}\.json"$/);
    const file = JSON.parse(r.text);
    expect(file.tables.memory_items.some((i: { field: string }) => i.field === 'colour')).toBe(true);
    expect(Object.keys(file.tables)).toEqual(expect.arrayContaining(['prices', 'quotes', 'workflows', 'workflow_versions', 'audit_log', 'source_documents']));
    for (const never of ['profiles', 'sessions', 'connection_secrets', 'digest_links', 'invitations', 'integration_connections']) expect(file.tables, never).not.toHaveProperty(never);
    expect(r.text).not.toMatch(/password_hash|ciphertext|token_hash/);
    const rec = (await s.o.actor.dal.find<{ action: string; after: { counts: Record<string, number> } }>('audit_log')).find((x) => x.action === 'export.created')!;
    expect(rec.after.counts.memory_items).toBeGreaterThan(0); // counts, never content
    for (const k of Object.keys(s.jar)) delete s.jar[k];
    await s.signIn('e@x.test');
    expect((await s.go('/settings')).text).not.toContain('Download everything');
    expect((await s.go('/settings/export', { method: 'POST' })).res.status).toBe(400);
  } finally { s.server.close(); }
});

test('client pages: adding a client, the stage and job and note forms, a preview with its two buttons, the stage editor and the owner view all render and work', async () => {
  const s = await boot();
  try {
    const home = (await s.go('/chat')).text;
    expect(home).not.toContain('action="/chat/client"'); // no form for a client: it all happens in the chat
    expect(home).not.toContain('name="email"');
    expect(home).toContain('No clients yet');
    // a message about a new client: the helper asks for what is missing, one thing at a time, and the same chat becomes the session
    const started = await s.go('/chat/start', { body: { text: 'I have a new client called Acme Trading' } });
    const path = started.res.headers.get('location')!;
    expect((await s.go(path)).text).toContain('an email address for them');
    expect((await s.go('/chat')).text).toContain('No clients yet'); // nothing is created until both are known
    await s.go(`${path}/send`, { body: { text: 'their address is buyer@acme.example.test' } });
    let page = (await s.go(path)).text;
    expect(page).toContain('Acme Trading');
    expect(page).toMatch(/Working memory: \d+% used/); // the context meter, with a way to compact
    expect(page).toContain('value="/compact"');
    // the chat is only a chat window: the client's own things are on a page of their own, one link away
    expect(page).toContain('href="' + path + '/client"');
    for (const gone of ['/stage"', '/job"', '/note"', '/pay"', 'Small jobs', 'Notes for this client']) expect(page).not.toContain(gone);
    page = (await s.go(path + '/client')).text;
    expect(page).toContain('Acme Trading');
    expect(page).toContain('href="' + path + '"');
    expect(page).toContain('action="' + path + '/stage"');
    expect(page).toContain('Small jobs (0)');
    expect(page).toContain('Notes for this client (0)');
    expect((await s.go('/chat')).text).toContain('class="stage">Received');

    await s.go(path + '/stage', { body: { stage: 'Quoted' } });
    expect((await s.go('/chat')).text).toContain('class="stage">Quoted');
    // one tap for the likely next step, no typing
    expect((await s.go(path)).text).toContain('action="' + path + '/prepare"');
    expect((await s.go(path + '/job', { body: { title: 'Book the truck' } })).res.headers.get('location')).toBe(path + '/client');
    expect((await s.go(path + '/client')).text).toContain('Book the truck');
    await s.go(path + '/note', { body: { text: 'Prefers mornings' } });
    page = (await s.go(path + '/client')).text;
    expect(page).toContain('Prefers mornings');
    expect(page).toContain('Share with the business');

    // a preview waiting for the button shows both buttons, and pressing one is a normal form post
    const sup = randomUUID();
    await s.o.actor.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Gamma', terms: {} });
    await s.o.actor.dal.insert('prices', { id: randomUUID(), counterparty_id: sup, item: 'item-one', value: 10, currency: 'USD', unit: 'kg', source_reference: 'source_document:t#1' });
    const { prepareQuote } = await import('../chat/session.ts');
    const threadId = path.split('/').pop()!;
    await prepareQuote(s.o.actor, async () => ({ lines: [{ item: 'item-one', quantity: 5, markup: 0.2 }] }), threadId, 'quote 5 item-one at 20%');
    page = (await s.go(path)).text;
    expect(page).toContain('not done yet');
    expect(page).toContain('action="' + path + '/do"');
    expect(page).toContain('action="' + path + '/no"');
    const [, approval] = page.match(new RegExp(path + '/do"[^>]*><input type="hidden" name="approval" value="([0-9a-f-]{36})"'))!;
    await s.go(path + '/do', { body: { approval } });
    page = (await s.go(path)).text;
    expect(page).toContain('The quote is approved');
    expect(page).not.toContain('action="' + path + '/do"');
    expect(page).not.toMatch(/\{"|undefined|\[object/);
    expect(page).not.toContain('Change the text first'); // nothing waiting now
    // a message waiting for "Do it" can be changed first; the person's words are what is approved, and a quote cannot be changed this way
    await s.go(path + '/prepare', { body: { kind: 'confirmation' } });
    page = (await s.go(path)).text;
    expect(page).toContain('Change the text first');
    expect(page).toContain('<textarea name="edited"');
    const [, approval2] = page.match(new RegExp(path + '/do"[^>]*><input type="hidden" name="approval" value="([0-9a-f-]{36})"'))!;
    await s.go(path + '/do', { body: { approval: approval2, edited: 'Hi, your order is confirmed. Thanks!', reason: 'friendlier' } });
    page = (await s.go(path)).text;
    expect(page).toContain('Hi, your order is confirmed. Thanks!');
    expect((await s.o.actor.dal.find<{ edited_after: { text: string } | null; reason: string | null }>('approvals', { id: approval2 }))[0]).toMatchObject({ edited_after: { text: 'Hi, your order is confirmed. Thanks!' }, reason: 'friendlier' });

    // the stage editor (Settings, admin) and the owner view (top of the Inbox, admin)
    expect((await s.go('/settings')).text).toContain('<textarea name="stages"');
    await s.go('/settings/stages', { body: { stages: 'Enquiry\nOffer\nWon' } });
    expect((await s.go('/settings')).text).toContain('Enquiry\nOffer\nWon');
    const inbox = (await s.go('/inbox')).text;
    expect(inbox).toContain('How the business is doing');
    expect(inbox).toContain('Nothing here is split by person');
    // a stage name that is no longer in the list does not break the client page
    expect((await s.go(path)).res.status).toBe(200);
    expect((await s.go('/settings')).text).toContain('Settings');
  } finally { s.server.close(); }
});

test('the Inbox opens as an overview: tiles that count each lane, the lanes themselves, and one-by-one still one link away', async () => {
  const s = await boot();
  try {
    const { createApproval, createWorkflow } = await import('../approvals/approvals.ts');
    const wf = await createWorkflow(s.o.actor, 'Check');
    const proposal = (change: string) => ({ change, before: { a: 1 }, after: { b: 2 }, source: { type: 'x', ref: 'x:1', link: '/inbox' }, confidence: { score: 0.5, reason: 'r' }, suggested_action: 'approve' as const });
    for (const [i, by] of ['agent:builder', 'agent:sales'].entries()) await createApproval(s.o.actor.dal, { workflowId: wf, step: `s${i}`, stepType: 'compare', createdBy: by, proposal: proposal(`Change number ${i}.`) });
    const page = (await s.go('/inbox')).text;
    expect(page).toContain('class="glance"');
    expect(page).toMatch(/<a href="#lane-decide"[^>]*><b>2<\/b>to decide<\/a>/);
    expect(page).toContain('id="lane-decide"');
    expect(page).not.toContain('Card 1 of');
    expect(page).toContain('href="/inbox?one=1"');
  } finally { s.server.close(); }
});
