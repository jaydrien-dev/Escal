import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Handing a one-time code to a waiting run (founder, 13 Nov 2026). The run asks; an Inbox request appears; any member of the organisation who has the phone or the mail types
// the code; it goes straight to the waiting run IN MEMORY and the platform types it into the site. The code is never written to the database, the audit log or a chat, and the
// model never sees it. If nobody answers in time the request expires and the run says so. A request that outlives the server (a restart) simply expires.
const waiting = new Map<string, (code: string | null) => void>();
const key = (tenantId: string, id: string) => `${tenantId}:${id}`;
export const WAIT_MS = 10 * 60_000;

export interface PortalRequest { id: string; run_id: string; question: string; status: 'open' | 'answered' | 'declined' | 'expired'; created_at: string }

/** Called by a run: opens a request and waits. Resolves with the code, or null if declined or timed out. */
export async function askForCode(dal: TenantDal, runId: string, question: string, waitMs = WAIT_MS): Promise<string | null> {
  const id = randomUUID();
  await dal.insert('portal_requests', { id, run_id: runId, question: question.slice(0, 300) });
  await appendAudit(dal, { actor: 'system:portal', action: 'portal.code_requested', entity: `portal_run:${runId}`, after: { request: id } });
  return new Promise<string | null>((ok) => {
    const done = async (code: string | null, status: 'expired') => { waiting.delete(key(dal.tenantId, id)); if (code === null && status) await dal.update('portal_requests', { status }, { id }).catch(() => undefined); ok(code); };
    const timer = setTimeout(() => void done(null, 'expired'), waitMs);
    waiting.set(key(dal.tenantId, id), (code) => { clearTimeout(timer); waiting.delete(key(dal.tenantId, id)); ok(code); });
  });
}

export const openRequests = async (a: Actor) => (await a.dal.find<PortalRequest>('portal_requests', { status: 'open' })).filter((r) => waiting.has(key(a.dal.tenantId, r.id))).sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));

/** A person answers (the code) or declines (null). The code is not stored anywhere. */
export async function answerRequest(a: Actor, id: string, code: string | null): Promise<void> {
  const [r] = await a.dal.find<PortalRequest>('portal_requests', { id });
  const resolve = waiting.get(key(a.dal.tenantId, id));
  if (!r || r.status !== 'open' || !resolve) throw new AccountError('That request is no longer waiting for a code.');
  const clean = code === null ? null : code.trim();
  if (clean !== null && !/^[A-Za-z0-9 -]{3,16}$/.test(clean)) throw new AccountError('A code is 3 to 16 letters or digits.');
  await a.dal.update('portal_requests', { status: clean === null ? 'declined' : 'answered', answered_by: a.profileId, answered_at: new Date().toISOString() }, { id });
  await appendAudit(a.dal, { actor: a.profileId, action: clean === null ? 'portal.code_declined' : 'portal.code_given', entity: `portal_run:${r.run_id}`, after: { request: id } }); // who, never what
  resolve(clean);
}
