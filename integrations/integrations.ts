import { randomBytes, randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { sha256 } from '../accounts/crypto.ts';
import { appendAudit } from '../audit/audit.ts';
import { createApproval } from '../approvals/approvals.ts';
import { isEnabled, type Flag } from '../config/flags.ts';
import type { Assist, Storage } from '../extraction/extract.ts';
import { receive, type Router } from '../ingestion/pipeline.ts';
import { TenantDal, type Queryable } from '../tenancy/dal.ts';
import { clearCredentials } from './secrets.ts';

// Spec 13.1 and 13.4: least-privilege scopes, read first, write only with approval,
// status always visible, revoke any time. Every outbound call goes through `callOut`.

export const PROVIDERS = {
  email: { flag: null, scopes: ['receive'], stub: false },
  google_drive: { flag: null, scopes: ['drive.readonly', 'drive.file'], stub: false }, // drive.file = only files this app creates
  google_workspace: { flag: null, scopes: ['drive.readonly', 'calendar.readonly', 'drive.file', 'calendar.events'], stub: false }, // files and calendar (Session 13B); made by connectWorkplace, not `connect`
  microsoft_365: { flag: null, scopes: ['Files.Read.All', 'Calendars.Read', 'Files.ReadWrite', 'Calendars.ReadWrite'], stub: false }, // the same, through Microsoft Graph
  mailbox: { flag: null, scopes: ['imap.read'], stub: false }, // a customer's own mailbox, read only (Session 13A); made by connectMailbox, not `connect`
  web_page: { flag: null, scopes: ['read'], stub: false }, // public pages that need no login, from an allow-list (Session 13E); made by addSite
  whatsapp: { flag: 'whatsapp', scopes: ['messages'], stub: false },
  stripe: { flag: 'accounting', scopes: ['read'], stub: false }, // a business's own read-only Stripe key (accounting helper); made by saveStripeKey, not `connect`
  stripe_webhook: { flag: 'accounting', scopes: ['read'], stub: false }, // the signing secret of the endpoint the admin made in Stripe; it only wakes a read, it is never trusted for a figure
  accounting: { flag: 'accounting', scopes: ['read'], stub: true },
  e_invoicing: { flag: 'e_invoicing', scopes: ['submit'], stub: true },
} as const satisfies Record<string, { flag: Flag | null; scopes: readonly string[]; stub: boolean }>;
export type Provider = keyof typeof PROVIDERS;

const fail = (m: string): never => { throw new AccountError(m); };
const known = (p: string): Provider => (p in PROVIDERS ? (p as Provider) : fail(`Unknown connection: ${p}`));

// The only way anything leaves the system. Tests pass a recording mock; a real client is not built.
export interface Net { request(provider: Provider, op: string, payload: unknown): Promise<unknown> }

interface Conn { id: string; provider: Provider; scopes: string[]; status: 'connected' | 'revoked' | 'error' }

export const listConnections = (dal: TenantDal) => dal.find<Conn>('integration_connections');

// Admin connects a provider with the scopes asked for (default: the first, which is the read-only one).
export async function connect(a: Actor, provider: string, scopes?: string[]): Promise<string> {
  await requireAdmin(a);
  const p = known(provider), def = PROVIDERS[p];
  if (def.stub) fail('This connection is not in this build.');
  if (p === 'mailbox') fail('Use the mailbox form to connect a mailbox.');
  if (p === 'stripe') fail('Add the Stripe key on the Money page.');
  if (p === 'google_workspace' || p === 'microsoft_365') fail('Use the files and calendar form to connect this.');
  if (def.flag && !(await isEnabled(a.dal, def.flag))) fail('This connection is switched off for your organisation.');
  const want = scopes?.length ? scopes : [def.scopes[0]];
  for (const s of want) if (!(def.scopes as readonly string[]).includes(s)) fail(`Unknown permission: ${s}`);
  return open(a.dal, a.profileId, p, want);
}

export async function open(dal: TenantDal, actor: string, provider: Provider, scopes: string[], secretHash?: string): Promise<string> {
  const id = randomUUID();
  await dal.insert('integration_connections', { id, provider, scopes, secret_hash: secretHash ?? null });
  await appendAudit(dal, { actor, action: 'connection.connected', entity: `connection:${id}`, after: { provider, scopes } });
  return id;
}

// Takes effect now: `callOut` and `receiveForwarded` read the status on every call.
export async function revoke(a: Actor, connectionId: string): Promise<void> {
  await requireAdmin(a);
  const [c] = await a.dal.find<Conn>('integration_connections', { id: connectionId });
  if (!c) fail('No such connection.');
  if (c.status === 'revoked') return;
  await a.dal.update('integration_connections', { status: 'revoked' }, { id: connectionId });
  await clearCredentials(a.dal, connectionId); // stored tokens and passwords go with it (a no-op when there are none)
  await appendAudit(a.dal, { actor: a.profileId, action: 'connection.revoked', entity: `connection:${connectionId}`, before: { status: c.status }, after: { status: 'revoked', provider: c.provider } });
}

export async function callOut(a: Actor, net: Net, provider: Provider, scope: string, op: string, payload: unknown): Promise<unknown> {
  const def = PROVIDERS[provider];
  if (def.stub) fail('This connection is not in this build.');
  if (def.flag && !(await isEnabled(a.dal, def.flag))) fail('This connection is switched off for your organisation.');
  const conns = await a.dal.find<Conn>('integration_connections', { provider, status: 'connected' });
  if (!conns.some((c) => c.scopes.includes(scope))) fail(`${provider} is not connected with permission "${scope}".`);
  return net.request(provider, op, payload);
}

// Connector stubs for the deferred systems: always refuse, never touch the network.
export const accountingStub = (a: Actor, net: Net, op: string) => callOut(a, net, 'accounting', 'read', op, null);
export const eInvoicingStub = (a: Actor, net: Net, op: string) => callOut(a, net, 'e_invoicing', 'submit', op, null);

// --- Email forwarding -----------------------------------------------------------------------
// The address is the organisation's inbox with a plus tag: `inbox+<tenant>.<secret>@gmail.com` (Gmail and most mail
// systems deliver it to `inbox@...`). The secret is lowercase hex because mail systems may change case. Only a hash of the secret is stored. Asking again
// rotates it: the old address stops working.

export async function enableEmailForwarding(a: Actor, inbox: string): Promise<string> {
  await requireAdmin(a);
  const [name, host] = inbox.toLowerCase().split('@');
  if (!/^[a-z0-9._-]+$/.test(name ?? '') || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host ?? '')) fail('Set a valid inbound email address first.');
  for (const c of await a.dal.find<Conn>('integration_connections', { provider: 'email', status: 'connected' })) await revoke(a, c.id);
  const secret = randomBytes(24).toString('hex');
  await open(a.dal, a.profileId, 'email', ['receive'], sha256(secret));
  return `${name}+${a.dal.tenantId}.${secret}@${host}`;
}

export interface Inbound { to: string; filename?: string; bytes: Buffer }

// Mail sent to the forwarding address goes through the same pipeline as an upload (Session 3).
// Unknown, wrong or revoked addresses are refused and nothing is stored.
export async function receiveForwarded(db: Queryable, st: Storage, assist: Assist, router: Router, m: Inbound) {
  const local = m.to.toLowerCase().match(/\+([^@+]+)@/)?.[1] ?? '';
  const [tenantId, secret] = local.split('.');
  let dal: TenantDal;
  try { dal = new TenantDal(db, tenantId); } catch { return fail('Unknown forwarding address.'); }
  const [c] = await dal.find<Conn & { secret_hash: string | null }>('integration_connections', { provider: 'email', secret_hash: sha256(secret ?? '') });
  if (!c || c.status !== 'connected') fail('Unknown forwarding address.');
  const sender = { dal, profileId: 'system:email', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' } as Actor;
  return receive(sender, st, assist, router, { filename: m.filename ?? 'forwarded.eml', bytes: m.bytes });
}

// --- Google Drive and Sheets ----------------------------------------------------------------
// Reference reads a file (drive.readonly). Export is a write: it becomes an approval first and
// only an approved one can be sent.

export const driveReference = (a: Actor, net: Net, fileId: string) => callOut(a, net, 'google_drive', 'drive.readonly', 'get', { fileId });

export interface DriveExport { filename: string; content: string }

export const requestDriveExport = (a: Actor, e: DriveExport, sourceRef: string): Promise<string> => requestWrite(a, `Save "${e.filename}" to your Google Drive`, e, sourceRef);

// Asks for an approval to send something outside (a person chose it). Drive exports and the Session 13B writes both come through here.
export async function requestWrite(a: Actor, change: string, after: unknown, sourceRef: string): Promise<string> {
  return createApproval(a.dal, {
    step: 'export', createdBy: a.profileId,
    proposal: {
      change, before: null, after,
      source: { type: 'export', ref: sourceRef, link: sourceRef }, confidence: { score: 'pending', reason: 'A person chose to export this.' }, suggested_action: 'approve',
    },
  });
}

// The one rule for anything sent outside after an approval (Drive export, and the Session 13B writes): it must be approved, the switch
// must be on, and it is claimed before it is sent, so two clicks cannot send it twice. If the send fails the claim is released.
export async function sendApproved<T, A>(a: Actor, approvalId: string, send: (after: A) => Promise<T>, audit?: { action: string; after: unknown }): Promise<T> {
  const [ap] = await a.dal.find<{ step: string; status: string; applied_at: Date | null; proposal: { after: unknown }; edited_after: unknown | null }>('approvals', { id: approvalId });
  if (!ap || ap.step !== 'export' || !ap.proposal?.after) fail('No such export.');
  if (ap.status !== 'approved') fail('This export has not been approved.');
  if (ap.applied_at) fail('This export was already sent.');
  if (!(await isEnabled(a.dal, 'third_party_send'))) fail('Sending to outside services is switched off for your organisation.');
  if (!(await a.dal.update('approvals', { applied_at: new Date().toISOString() }, { id: approvalId, applied_at: null }))) fail('This export was already sent.');
  try {
    const out = await send((ap.edited_after ?? ap.proposal.after) as A);
    if (audit) await appendAudit(a.dal, { actor: a.profileId, action: audit.action, entity: `approval:${approvalId}`, after: audit.after });
    return out;
  } catch (e) { await a.dal.update('approvals', { applied_at: null }, { id: approvalId }); throw e; }
}

// Sends what the approver approved (their edit if they made one), once.
export const applyDriveExport = (a: Actor, net: Net, approvalId: string): Promise<unknown> =>
  sendApproved(a, approvalId, (after: DriveExport) => after.filename === undefined ? fail('No such export.') : callOut(a, net, 'google_drive', 'drive.file', 'create', after), { action: 'connection.export_sent', after: { provider: 'google_drive' } });
