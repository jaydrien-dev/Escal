import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { newSecret, sha256 } from '../accounts/crypto.ts';
import { appendAudit } from '../audit/audit.ts';
import { TenantDal, type Queryable } from '../tenancy/dal.ts';
import { checkJob, JobRefused, KNOWN_AGENTS, type LocalJob } from './policy.ts';

// The server's side of the desktop connector (Session 31, founder 24 Nov 2026). The owner's computer dials OUT (no open port); this registry holds one live socket per business, keyed by the
// tenant the key belongs to, so a job for one business can only ever be written to that business's socket. The server sends typed jobs, never a command; the computer asks its owner first.
interface Live { ws: WebSocket; folders: string[]; agents: string[]; since: number }
const live = new Map<string, Live>();
const SYSTEM = '00000000-0000-0000-0000-000000000000';
const FINAL = new Set(['done', 'declined', 'refused', 'failed']);
export interface LocalJobRow { id: string; kind: string; agent: string | null; folder: string; status: string; summary: string | null; change: string | null; counts: Record<string, number> | null; created_at: Date | string; finished_at: Date | string | null }

export const computerOf = (tenantId: string): { folders: string[]; agents: string[]; since: number } | null => { const l = live.get(tenantId); return l ? { folders: l.folders, agents: l.agents, since: l.since } : null; };

/** A new key for this business's computer, shown once and kept only as a hash. Any older key stops working and its computer is let go. */
export async function newConnectorKey(a: Actor): Promise<string> {
  await requireAdmin(a);
  for (const k of await a.dal.find<{ id: string; revoked_at: unknown }>('connector_keys')) if (!k.revoked_at) await a.dal.update('connector_keys', { revoked_at: new Date().toISOString() }, { id: k.id });
  live.get(a.dal.tenantId)?.ws.close(4001, 'key replaced');
  const secret = newSecret();
  await a.dal.insert('connector_keys', { id: randomUUID(), key_hash: sha256(secret), created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'connector.key_made', entity: 'connector' });
  return `${a.dal.tenantId}.${secret}`;
}

export async function hasConnectorKey(dal: TenantDal): Promise<boolean> { return (await dal.find<{ revoked_at: unknown }>('connector_keys')).some((k) => !k.revoked_at); }

async function dalForKey(db: Queryable, token: string): Promise<{ dal: TenantDal; keyId: string } | null> {
  const [tenant, secret] = token.split('.');
  if (!tenant || !secret) return null;
  let dal: TenantDal;
  try { dal = new TenantDal(db, tenant); } catch { return null; }
  const k = (await dal.find<{ id: string; revoked_at: unknown }>('connector_keys', { key_hash: sha256(secret) })).find((x) => !x.revoked_at);
  return k ? { dal, keyId: k.id } : null;
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });

/** The HTTP upgrade for /connector. The key is in the Authorization header (never the address, so it is not logged). */
export function acceptConnector(db: Queryable, req: IncomingMessage, socket: Duplex, head: Buffer): void {
  const deny = () => { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); socket.destroy(); };
  const token = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
  if (!token) return deny();
  void dalForKey(db, token).then((k) => { if (!k) return deny(); wss.handleUpgrade(req, socket, head, (ws) => serve(k.dal, k.keyId, ws)); }, deny);
}

function serve(dal: TenantDal, keyId: string, ws: WebSocket): void {
  const id = dal.tenantId;
  live.get(id)?.ws.close(4000, 'another computer connected'); // one computer per business for now
  const me: Live = { ws, folders: [], agents: [], since: Date.now() };
  live.set(id, me);
  void dal.update('connector_keys', { last_seen_at: new Date().toISOString() }, { id: keyId }).catch(() => 0);
  ws.on('message', (raw) => {
    void (async () => {
      let m: Record<string, unknown>;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.type === 'hello') {
        const names = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, 50) : []);
        me.folders = names(m.folders); me.agents = names(m.agents).filter((s) => (KNOWN_AGENTS as readonly string[]).includes(s));
        await appendAudit(dal, { actor: SYSTEM, action: 'connector.connected', entity: 'connector', after: { folders: me.folders.length, agents: me.agents } });
      } else if (m.type === 'result') await finish(dal, m);
    })().catch((e) => console.error('connector: could not handle a message from the computer:', e));
  });
  ws.on('close', () => {
    if (live.get(id) !== me) return; // replaced by a newer connection
    live.delete(id);
    // A job the computer never answered is not left looking alive.
    void (async () => {
      for (const j of await dal.find<{ id: string; status: string }>('local_jobs', { status: 'sent' })) await closeJob(dal, j.id, 'failed', 'The computer disconnected before it answered.', null, null);
      await appendAudit(dal, { actor: SYSTEM, action: 'connector.disconnected', entity: 'connector' });
    })().catch(() => undefined);
  });
}

async function closeJob(dal: TenantDal, id: string, status: string, summary: string, change: string | null, counts: Record<string, number> | null): Promise<void> {
  // Only a job still waiting changes, once: a second answer (or one for another business's job id) matches nothing.
  const n = await dal.update('local_jobs', { status, summary: summary.slice(0, 20_000), change: change?.slice(0, 200_000) ?? null, counts, finished_at: new Date().toISOString() }, { id, status: 'sent' });
  if (!n) return;
  const [j] = await dal.find<{ kind: string; agent: string | null; folder: string }>('local_jobs', { id });
  await appendAudit(dal, { actor: SYSTEM, action: `local.job_${status}`, entity: `local_job:${id}`, after: { kind: j?.kind, agent: j?.agent, folder: j?.folder, counts } }); // counts only, never the code or the file names
}

async function finish(dal: TenantDal, m: Record<string, unknown>): Promise<void> {
  const status = String(m.status);
  if (typeof m.id !== 'string' || !FINAL.has(status)) return;
  const counts = m.counts && typeof m.counts === 'object' ? Object.fromEntries(Object.entries(m.counts as Record<string, unknown>).filter(([, v]) => typeof v === 'number').slice(0, 10)) as Record<string, number> : null;
  await closeJob(dal, m.id, status, typeof m.summary === 'string' ? m.summary : '', typeof m.change === 'string' ? m.change : null, counts);
}

/** Ask this business's own computer to do one typed job. Refused (and audited) here if it is not one the computer said it can do; the computer still asks its owner and checks again. */
export async function sendLocalJob(a: Actor, spec: { kind: string; agent?: string; folder: string; brief?: string; minutes?: number; by?: string }): Promise<string> {
  await requireAdmin(a);
  const l = live.get(a.dal.tenantId);
  if (!l || l.ws.readyState !== 1) throw new AccountError('No computer of yours is connected right now, so nothing was started. Open the Escal app on your computer and try again.');
  const id = randomUUID();
  let job: LocalJob;
  try {
    job = checkJob({ ...spec, id });
    if (!l.folders.includes(job.folder)) throw new JobRefused('Your computer has no folder with that name.');
    if (job.kind === 'agent' && !l.agents.includes(job.agent!)) throw new JobRefused('That coding agent is not set up on your computer.');
  } catch (e) {
    if (e instanceof JobRefused) await appendAudit(a.dal, { actor: a.profileId, action: 'local.job_refused', entity: 'local_job:none', after: { kind: spec.kind, agent: spec.agent ?? null, folder: spec.folder, why: e.message } });
    throw e instanceof JobRefused ? new AccountError(e.message) : e;
  }
  // The same request is never sent twice while the first still waits for the owner (found live 24 Nov: a helper asked again because it could not see the first).
  const waiting = (await a.dal.find<{ kind: string; agent: string | null; folder: string; brief: string; created_at: Date | string }>('local_jobs', { status: 'sent' }))
    .some((j) => j.kind === job.kind && (j.agent ?? undefined) === job.agent && j.folder === job.folder && j.brief === job.brief && Date.now() - +new Date(j.created_at) < 30 * 60_000);
  if (waiting) throw new AccountError('That same request is already waiting for the owner to say Do it on their computer, so it was not sent again. Do not ask again; wait for the owner.');
  await a.dal.insert('local_jobs', { id, kind: job.kind, agent: job.agent ?? null, folder: job.folder, brief: job.brief, minutes: job.minutes, created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'local.job_sent', entity: `local_job:${id}`, after: { by: spec.by ?? 'person', kind: job.kind, agent: job.agent ?? null, folder: job.folder, minutes: job.minutes } });
  l.ws.send(JSON.stringify({ type: 'job', ...job }));
  return id;
}

export const listLocalJobs = async (dal: TenantDal, n = 10): Promise<LocalJobRow[]> => (await dal.find<LocalJobRow>('local_jobs')).sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at)).slice(0, n);
