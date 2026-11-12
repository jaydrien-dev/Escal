import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { totpNow } from '../accounts/crypto.ts';
import { canDecide, createApproval, createWorkflow } from '../approvals/approvals.ts';
import { sessions } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import { listen } from '../web/server.ts';
import { storage } from './fixtures.ts';
import { addMember, allowPrivacy, appDb, org, PW } from './helpers.ts';

// Clients brought in by other people are in the chat too, with who brought each one; anyone can work on them, and doing so makes the client theirs as well,
// with everything a person can do on their own clients (including deciding its quotes). An easy way to pass work around.

async function boot() {
  const db = await appDb();
  const o = await org(db);
  const jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'j', answers: { q: { type: 'choice', choice: 'other', confidence: 0.9 } } }; } } });
  const server = await listen(db, storage(), 0, { jev, drafter: { model: 'x', promptVersion: 'x', draft: async () => { throw new Error('unused'); } }, writer: { model: 'x', promptVersion: 'x', write: async () => 'ok' } });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = async (email: string, code?: string) => {
    const jar: Record<string, string> = {};
    const go = async (path: string, body?: Record<string, string>) => {
      const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual', body: body && new URLSearchParams(body), headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } });
      for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      return { res, text: await res.text() };
    };
    await go('/login', { email, password: PW, ...(code && { code }) });
    return go;
  };
  const alice = await addMember(db, o.actor, 'alice@x.test', 'employee'), bob = await addMember(db, o.actor, 'bob@x.test', 'employee');
  const A = await authenticate(db, alice.token), B = await authenticate(db, bob.token);
  return { db, o, server, login, A, B };
}
const accessOf = (a: Awaited<ReturnType<typeof boot>>['A'], clientId: string) => a.dal.find<{ profile_id: string; revoked_at: unknown }>('client_access', { counterparty_id: clientId }).then((r) => r.filter((x) => !x.revoked_at).map((x) => x.profile_id));

test('the session list says whose each client is: mine (handled by me), brought in by others (with the name), and ones that came in by email (everyone handles them)', async () => {
  const s = await boot();
  try {
    const mineC = await createClient(s.B, 'Bob Client', { email: 'bc@client.example.test' });
    const hers = await createClient(s.A, 'Alice Client', { email: 'ac@client.example.test' });
    const mail = await createClient(s.A, 'Mail Client', { email: 'mc@client.example.test', everyone: true });
    await s.o.actor.dal.insert('audit_log', { id: randomUUID(), actor: 'system:mailbox', action: 'client.opened_from_email', entity: `counterparty:${mail.clientId}`, after: {} }).catch(() => undefined);
    const list = await sessions(s.B);
    const by = (id: string) => list.find((x) => x.client?.id === id)!.client!;
    expect(by(mineC.clientId)).toMatchObject({ mine: true, by: 'bob@x.test' });
    expect(by(hers.clientId)).toMatchObject({ mine: false, by: 'alice@x.test' });
    expect(by(mail.clientId).mine).toBe(true); // everyone handles a client who came in by email
  } finally { s.server.close(); }
});

test('the chat page has a part "Brought in by others" with who brought each client; your own are under Clients; nobody sees a part with nothing in it', async () => {
  const s = await boot();
  try {
    await createClient(s.B, 'Bob Client', { email: 'bc@client.example.test' });
    await createClient(s.A, 'Alice Client', { email: 'ac@client.example.test' });
    const bob = await s.login('bob@x.test');
    const page = (await bob('/chat')).text;
    expect(page).toContain('Brought in by others');
    expect(page).toMatch(/Alice Client<\/a>[\s\S]*?brought in by alice@x.test/);
    const section = page.slice(page.indexOf('Brought in by others'));
    expect(section).toContain('Alice Client');
    expect(page.slice(0, page.indexOf('Brought in by others'))).toContain('Bob Client');
    expect(page.slice(0, page.indexOf('Brought in by others'))).not.toContain('Alice Client');
    const lone = await boot();
    try { await createClient(lone.B, 'Only Mine', { email: 'om@client.example.test' }); expect((await (await lone.login('bob@x.test'))('/chat')).text).not.toContain('Brought in by others'); } finally { lone.server.close(); }
  } finally { s.server.close(); }
});

test('working on someone else\'s client makes it yours too: viewing does not, acting does, it is audited with who brought it in, and the client moves to your own part and its quotes become yours to decide', async () => {
  const s = await boot();
  try {
    const c = await createClient(s.A, 'Alice Client', { email: 'ac@client.example.test' });
    const qid = randomUUID();
    await s.o.actor.dal.insert('quotes', { id: qid, client_id: c.clientId, items: [], margin: 0.2, status: 'pending_approval' });
    const wf = await createWorkflow(s.o.actor, 'Quotes');
    const apId = await createApproval(s.o.actor.dal, { workflowId: wf, step: 'quote', stepType: 'draft', createdBy: 'agent:sales', proposal: { change: 'Quote Alice Client.', before: null, after: { n: 1 }, source: { type: 'quote', ref: `quote:${qid}`, link: '/inbox' }, confidence: { score: 0.9, reason: 'r' }, suggested_action: 'approve' } });
    const ap = (await s.o.actor.dal.find<never>('approvals', { id: apId }))[0];
    const bob = await s.login('bob@x.test');
    expect(await canDecide(s.B, ap)).toBe(false);
    await bob(`/chat/t/${c.threadId}`); await bob(`/chat/t/${c.threadId}/client`); // looking is not working
    expect(await accessOf(s.A, c.clientId)).toEqual([s.A.profileId]);
    expect((await bob(`/chat/t/${c.threadId}/note`, { text: 'Called, wants a price by Friday.' })).res.status).toBe(303); // doing something is
    expect((await accessOf(s.A, c.clientId)).sort()).toEqual([s.A.profileId, s.B.profileId].sort());
    const [audit] = await s.o.actor.dal.find<{ after: { brought_in_by: string | null } }>('audit_log', { action: 'client.picked_up' });
    expect(audit.after.brought_in_by).toBe('alice@x.test');
    expect(await canDecide(s.B, ap)).toBe(true); // the quote is now Bob's to decide as well
    const page = (await bob('/chat')).text;
    expect(page).not.toContain('Brought in by others'); // it moved to his own clients
    expect(page).toContain('Alice Client');
    // Alice still handles it: nobody lost anything
    expect(await canDecide(s.A, ap)).toBe(true);
    // doing it again changes nothing
    await bob(`/chat/t/${c.threadId}/note`, { text: 'Another note.' });
    expect(await s.o.actor.dal.find('audit_log', { action: 'client.picked_up' })).toHaveLength(1);
  } finally { s.server.close(); }
});

test('an ordinary chat is not a client, so nothing is picked up there; an admin sharing a client is not taking it on', async () => {
  const s = await boot();
  try {
    const c = await createClient(s.A, 'Alice Client', { email: 'ac@client.example.test' });
    const admin = await s.login('a@x.test', totpNow(s.o.secret));
    await admin(`/chat/t/${c.threadId}/share`, { person: s.B.profileId });
    expect(await s.o.actor.dal.find('audit_log', { action: 'client.picked_up' })).toHaveLength(0);
    expect(await accessOf(s.A, c.clientId)).toContain(s.B.profileId); // shared, not picked up
    const bob = await s.login('bob@x.test');
    const start = await bob('/chat/start', { text: 'What is the weather like for shipping?' });
    expect([200, 303]).toContain(start.res.status);
    expect(await s.o.actor.dal.find('audit_log', { action: 'client.picked_up' })).toHaveLength(0);
  } finally { s.server.close(); }
});

test('what another person wrote in a client\'s chat shows like a group chat: on the left with their name, no notice; your own stay on the right; the sessions stay separate', async () => {
  const s = await boot();
  try {
    const c = await createClient(s.A, 'Alice Client', { email: 'ac@client.example.test' });
    const own = await createClient(s.B, 'Bob Client', { email: 'bc@client.example.test' });
    const say = (client: typeof c, who: typeof s.A, text: string) => s.o.actor.dal.insert('chat_messages', { id: randomUUID(), role: 'user', author: who.profileId, content: text, thread_id: client.threadId, agent: null });
    await say(c, s.A, 'Alice here: quote him 300 please.');
    await say(c, s.B, 'Bob here: I will take the delivery date.');
    await say(own, s.B, 'A private note in my own client.');
    const alice = await s.login('alice@x.test');
    const page = (await alice(`/chat/t/${c.threadId}`)).text;
    expect(page).toMatch(/class="b user"[^>]*><div class="bubble"><p class="msg-text">Alice here: quote him 300 please\./); // her own words: the usual right-hand bubble
    expect(page).toMatch(/class="b agent person"[\s\S]*?<p class="msg-meta">bob@x\.test<\/p><p class="msg-text">Bob here: I will take the delivery date\./); // Bob's: left, with his name
    expect(page).not.toContain('A private note in my own client.'); // another client's chat is another session
    // Bob sees his own words on the right and Alice's on the left
    const bob = await s.login('bob@x.test');
    const bobPage = (await bob(`/chat/t/${c.threadId}`)).text;
    expect(bobPage).toMatch(/class="b user"[^>]*><div class="bubble"><p class="msg-text">Bob here:/);
    expect(bobPage).toMatch(/class="b agent person"[\s\S]*?alice@x\.test<\/p>/);
    expect(bobPage).not.toMatch(/notif|toast|alert\(/i);
  } finally { s.server.close(); }
});
