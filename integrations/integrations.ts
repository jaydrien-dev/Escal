import { randomBytes, randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { sha256 } from '../accounts/crypto.ts';
import { appendAudit } from '../audit/audit.ts';
import { createApproval, createWorkflow } from '../approvals/approvals.ts';
import { isEnabled, type Flag } from '../config/flags.ts';
import type { Assist, Storage } from '../extraction/extract.ts';
import { receive, type Router } from '../ingestion/pipeline.ts';
import { TenantDal, type Queryable } from '../tenancy/dal.ts';

// Spec 13.1 and 13.4: least-privilege scopes, read first, write only with approval,
// status always visible, revoke any time. Every outbound call goes through `callOut`.

export const PROVIDERS = {
  email: { flag: null, scopes: ['receive'], stub: false },
  google_drive: { flag: null, scopes: ['drive.readonly', 'drive.file'], stub: false }, // drive.file = only files this app creates
  whatsapp: { flag: 'whatsapp', scopes: ['messages'], stub: false },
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
  if (def.flag && !(await isEnabled(a.dal, def.flag))) fail('This connection is switched off for your organisation.');
  const want = scopes?.length ? scopes : [def.scopes[0]];
  for (const s of want) if (!(def.scopes as readonly string[]).includes(s)) fail(`Unknown permission: ${s}`);
  return open(a.dal, a.profileId, p, want);
}

async function open(dal: TenantDal, actor: string, provider: Provider, scopes: string[], secretHash?: string): Promise<string> {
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
const EXPORT_WORKFLOW = 'Drive export';

export async function requestDriveExport(a: Actor, e: DriveExport, sourceRef: string): Promise<string> {
  const wf = (await a.dal.find<{ id: string; name: string }>('workflows')).find((w) => w.name === EXPORT_WORKFLOW);
  return createApproval(a.dal, {
    workflowId: wf?.id ?? await createWorkflow(a, EXPORT_WORKFLOW), step: 'export', stepType: 'send', createdBy: a.profileId,
    proposal: {
      change: `Save "${e.filename}" to your Google Drive`, before: null, after: e,
      source: { type: 'export', ref: sourceRef, link: sourceRef }, confidence: { score: 'pending', reason: 'A person chose to export this.' }, suggested_action: 'approve',
    },
  });
}

// Sends what the approver approved (their edit if they made one), once.
export async function applyDriveExport(a: Actor, net: Net, approvalId: string): Promise<unknown> {
  const [ap] = await a.dal.find<{ status: string; applied_at: Date | null; proposal: { after: DriveExport }; edited_after: DriveExport | null }>('approvals', { id: approvalId });
  if (!ap || ap.proposal?.after?.filename === undefined) fail('No such export.');
  if (ap.status !== 'approved') fail('This export has not been approved.');
  if (ap.applied_at) fail('This export was already sent.');
  if (!(await isEnabled(a.dal, 'third_party_send'))) fail('Sending to outside services is switched off for your organisation.');
  const out = await callOut(a, net, 'google_drive', 'drive.file', 'create', ap.edited_after ?? ap.proposal.after);
  await a.dal.update('approvals', { applied_at: new Date().toISOString() }, { id: approvalId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'connection.export_sent', entity: `approval:${approvalId}`, after: { provider: 'google_drive' } });
  return out;
}
