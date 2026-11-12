import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';

// A chat for each client (founder, 8 Nov 2026). The client is what the business is organised around: one conversation, one
// stage, one place for the quotes and approvals about them. The stages are one list for the whole business, edited by an
// admin. Stages are placeholders until the founder names them (open decision). A stage changes only when a person moves it
// (every move is audited); moving it by recorded evidence is Session 13H. The platform cannot see money arrive, so "Paid"
// is a person's mark, never the platform's own claim, until a payment service is connected (future-ideas).

// Lost is an outcome outside the line (a client can end there from any stage), so it is not in the list and not counted as work in progress.
export const LOST = 'Lost';
export const DEFAULT_STAGES = ['Received', 'Quoted', 'Waiting', 'Confirmed', 'Prepared', 'Delivered', 'Paid', 'Closed'];
const MAX_STAGES = 12;
const fail = (m: string): never => { throw new AccountError(m); };

export const stagesFrom = (settings: unknown): string[] => {
  const s = settings as { stages?: unknown } | null | undefined;
  return Array.isArray(s?.stages) && s.stages.length && s.stages.every((x) => typeof x === 'string') ? s.stages as string[] : DEFAULT_STAGES;
};
export async function stageList(a: Actor): Promise<string[]> {
  return stagesFrom((await getOrganisation(a))?.settings);
}

export async function setStages(a: Actor, names: string[]): Promise<void> {
  await requireAdmin(a);
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (!clean.length) fail('Give at least one stage.');
  if (clean.length > MAX_STAGES) fail(`Use at most ${MAX_STAGES} stages.`);
  if (clean.some((n) => n.length > 40)) fail('Keep each stage name under 40 characters.');
  if (new Set(clean.map((n) => n.toLowerCase())).size !== clean.length) fail('Each stage needs its own name.');
  const cur = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...cur, stages: clean } });
}

interface Client { id: string; name: string; stage: string | null }
const clients = (a: Actor) => a.dal.find<Client & { type: string }>('counterparties', { type: 'client' });

// Every client is shown to everyone in the organisation (founder, 10 Nov 2026). Who handles a client (client_access) decides its quotes
// and messages; the session shows who brought the client in.
export async function visibleClientIds(a: Actor): Promise<Set<string>> {
  return new Set((await clients(a)).map((c) => c.id));
}

// Who first handled the client: the person's name, or null when an email from the client opened the session.
export async function broughtInBy(a: Actor, clientId: string): Promise<string | null> {
  const [first] = (await a.dal.find<{ created_by: string }>('chat_threads', { client_id: clientId }));
  const opened = (await a.dal.find('audit_log', { action: 'client.opened_from_email', entity: `counterparty:${clientId}` })).length > 0;
  if (opened || !first) return null;
  return (await a.dal.find<{ name: string }>('profiles', { id: first.created_by }))[0]?.name ?? null;
}
export const canSeeClient = async (a: Actor, clientId: string) => (await visibleClientIds(a)).has(clientId);

export async function getClient(a: Actor, clientId: string): Promise<Client> {
  const c = (await clients(a)).find((x) => x.id === clientId);
  if (!c || !(await canSeeClient(a, clientId))) fail('That client does not exist.'); // the same words whether it is missing or hidden
  return { id: c!.id, name: c!.name, stage: c!.stage };
}

async function grant(a: Actor, clientId: string, profileId: string) {
  const have = (await a.dal.find<{ counterparty_id: string; profile_id: string; revoked_at: Date | null }>('client_access')).some((x) => x.counterparty_id === clientId && x.profile_id === profileId && !x.revoked_at);
  if (have) return;
  await a.dal.insert('client_access', { id: randomUUID(), counterparty_id: clientId, profile_id: profileId, granted_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'client.access_granted', entity: `counterparty:${clientId}`, after: { profile: profileId } });
}

// Anyone may take on a client someone else brought in, just by working on it (founder, 13 Nov 2026: an easy way to pass work around). The first thing they do in
// its chat (say something, prepare a quote, press Do it) makes them one of the people who handle it, so from then on it is theirs in every way, quotes and
// messages included. Nobody loses the client; it is audited with who brought it in.
export async function pickUp(a: Actor, clientId: string): Promise<boolean> {
  await getClient(a, clientId);
  if ((await a.dal.find<{ counterparty_id: string; profile_id: string; revoked_at: Date | null }>('client_access')).some((x) => x.counterparty_id === clientId && x.profile_id === a.profileId && !x.revoked_at)) return false;
  const from = await broughtInBy(a, clientId);
  await grant(a, clientId, a.profileId);
  await appendAudit(a.dal, { actor: a.profileId, action: 'client.picked_up', entity: `counterparty:${clientId}`, after: { brought_in_by: from } });
  return true;
}

// Opens a client and its chat. The person who opens it can see it; an admin can share it with others. A client opened by an incoming
// email (chat/intake.ts) has an address, and everyone on the team handles it, since nobody opened it.
export async function createClient(a: Actor, name: string, o: { email?: string; everyone?: boolean; threadId?: string } = {}): Promise<{ clientId: string; threadId: string }> {
  let n = name.trim().replace(/\s+/g, ' ').slice(0, 80);
  const email = o.email?.trim().toLowerCase() || null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('That does not look like an email address.');
  if (email && (await a.dal.find<{ email: string | null }>('counterparties')).some((c) => c.email?.toLowerCase() === email)) fail('There is already a client with that address.');
  const taken = async () => (await a.dal.find<{ name: string }>('counterparties')).some((c) => c.name.toLowerCase() === n.toLowerCase());
  if (!n && email) n = email;
  if (!n) fail('Give the client a name.');
  if (await taken()) { if (!email) fail('There is already a client or supplier with that name.'); n = `${n} (${email})`.slice(0, 120); }
  const clientId = randomUUID();
  const threadId = o.threadId ?? randomUUID();
  const first = (await stageList(a))[0];
  await a.dal.insert('counterparties', { id: clientId, type: 'client', name: n, terms: {}, stage: first, ...(email && { email }) });
  // A chat that turned out to be about a new client becomes that client's session in place (once: only a chat with no client yet).
  if (o.threadId) { if (!(await a.dal.update('chat_threads', { client_id: clientId, title: n }, { id: threadId, client_id: null }))) fail('That chat already belongs to a client.'); }
  else await a.dal.insert('chat_threads', { id: threadId, title: n, agent: null, client_id: clientId, created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'client.created', entity: `counterparty:${clientId}`, after: { stage: first, thread: threadId, ...(email && { from_email: true }) } });
  if (o.everyone) for (const p of await a.dal.find<{ id: string; status: string }>('profiles')) { if (p.status === 'active') await grant(a, clientId, p.id); }
  else await grant(a, clientId, a.profileId);
  return { clientId, threadId };
}

export async function shareClient(a: Actor, clientId: string, profileId: string): Promise<void> {
  await requireAdmin(a);
  await getClient(a, clientId);
  if (!(await a.dal.find('profiles', { id: profileId })).length) fail('That person is not in this organisation.');
  await grant(a, clientId, profileId);
}

// A person moves a client to a stage in the list. Audited with who and from where.
export async function setClientStage(a: Actor, clientId: string, stage: string, evidence?: string): Promise<void> {
  const c = await getClient(a, clientId);
  if (stage !== LOST && !(await stageList(a)).includes(stage)) fail('Choose a stage from the list.');
  if (c.stage === stage) return;
  await a.dal.update('counterparties', { stage }, { id: clientId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'client.stage_changed', entity: `counterparty:${clientId}`, before: { stage: c.stage }, after: { stage, by: evidence ? 'evidence' : 'person', ...(evidence && { evidence }) } });
}

// The address a message to this client goes to. Typed by a person; one client per address.
export async function setClientEmail(a: Actor, clientId: string, email: string): Promise<void> {
  await getClient(a, clientId);
  const e = email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) fail('That does not look like an email address.');
  if ((await a.dal.find<{ id: string; email: string | null }>('counterparties')).some((c) => c.id !== clientId && c.email?.toLowerCase() === e)) fail('There is already a client with that address.');
  await a.dal.update('counterparties', { email: e }, { id: clientId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'client.email_set', entity: `counterparty:${clientId}`, after: { domain: e.split('@')[1] } });
}

// Ends a person's access to a client. Nothing is deleted: the access row is marked ended. The person who opened a client can be removed too;
// an admin always sees every client.
export async function unshareClient(a: Actor, clientId: string, profileId: string): Promise<void> {
  await requireAdmin(a);
  await getClient(a, clientId);
  const n = await a.dal.update('client_access', { revoked_at: new Date().toISOString() }, { counterparty_id: clientId, profile_id: profileId, revoked_at: null });
  if (!n) fail('That person does not have access.');
  await appendAudit(a.dal, { actor: a.profileId, action: 'client.access_ended', entity: `counterparty:${clientId}`, after: { profile: profileId } });
}
export async function peopleWithAccess(a: Actor, clientId: string): Promise<{ id: string; name: string }[]> {
  await requireAdmin(a);
  const names = new Map((await a.dal.find<{ id: string; name: string }>('profiles')).map((p) => [p.id, p.name]));
  return (await a.dal.find<{ counterparty_id: string; profile_id: string; revoked_at: Date | null }>('client_access')).filter((x) => x.counterparty_id === clientId && !x.revoked_at).map((x) => ({ id: x.profile_id, name: names.get(x.profile_id) ?? '?' }));
}
