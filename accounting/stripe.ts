import { createHmac, timingSafeEqual } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { baseUrl, netFetch, type FetchOpts } from '../integrations/net.ts';
import { open, revoke } from '../integrations/integrations.ts';
import { clearCredentials, getCredentials, putCredentials } from '../integrations/secrets.ts';
import { accountingOn, addMoney, OFF, type MoneyKind } from './accounting.ts';

// Payments seen in Stripe (founder, 17 Nov 2026). READ ONLY: the platform accepts only a restricted key (starts rk_) or a test key (sk_test_); a live secret key can move money, so it is refused outright.
// The key is read from the host's environment (STRIPE_API_KEY, empty placeholder in .env.example), is never stored per business yet, never shown, never given to a model and never written to a log or the audit.
// One call to the balance history covers payments, refunds, payouts and fees. The same Stripe id is never recorded twice. NOT tested against the live service: no account yet; tests use a stand-in.
export const PAGE_SIZE = 100;
export const MAX_PAGES = 3; // placeholder: 300 entries per read; a bigger history is read over several reads
type Env = Record<string, string | undefined>;

export function keyProblem(key: string | undefined): string | null {
  const k = key?.trim();
  if (!k) return 'No Stripe key is set on this server (STRIPE_API_KEY), so nothing was read.';
  if (k.startsWith('rk_') || k.startsWith('sk_test_')) return null;
  return 'The Stripe key is not a restricted read-only key (it must start with rk_). A key that can move money is never accepted. Nothing was read.';
}

interface Src { description?: string | null; metadata?: Record<string, string> | null; statement_descriptor?: string | null }
interface Txn { id: string; amount: number; currency: string; created: number; fee?: number; type: string; description?: string | null; source?: Src | string | null }
// The reference a payer was asked to quote (an invoice or quote code such as PAY-2026-0001), if Stripe carries one in the description or the metadata. Only the text; the platform decides later whether it names a real record.
export const REF = /\b[A-Z]{3}-\d{4}-\d{4}\b/;
export function referenceIn(t: Txn): string | null {
  const s = typeof t.source === 'object' && t.source ? t.source : {};
  return [t.description, s.description, s.statement_descriptor, ...Object.values(s.metadata ?? {})].filter(Boolean).join(' ').match(REF)?.[0] ?? null;
}
const KIND: Record<string, MoneyKind> = { charge: 'payment_in', payment: 'payment_in', refund: 'refund', payment_refund: 'refund', payout: 'payout', stripe_fee: 'fee', application_fee: 'fee' };
const day = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

// A business's own key (put on the Money page by an admin, sealed in connection_secrets, never shown again) wins over the host's STRIPE_API_KEY.
const own = async (a: Actor) => (await a.dal.find<{ id: string }>('integration_connections', { provider: 'stripe', status: 'connected' }))[0];
export const ownConnection = own;
export async function hasOwnKey(a: Actor): Promise<boolean> { return !!(await own(a)); }
async function keyFor(a: Actor, env: Env): Promise<string | undefined> { // the sealing secret is always the server's, whatever settings a caller passes
  const c = await own(a), creds = c ? await getCredentials(a.dal, c.id).catch(() => null) : null;
  return creds?.kind === 'password' ? creds.password : env.STRIPE_API_KEY;
}
export async function saveStripeKey(a: Actor, key: string): Promise<void> {
  await requireAdmin(a);
  if (!(await accountingOn(a))) throw new AccountError(OFF);
  const bad = keyProblem(key);
  if (bad) throw new AccountError(bad);
  const have = await own(a), id = have?.id ?? await open(a.dal, a.profileId, 'stripe', ['read']);
  await putCredentials(a.dal, id, { kind: 'password', password: key.trim() });
  await appendAudit(a.dal, { actor: a.profileId, action: 'accounting.stripe_key_saved', entity: `connection:${id}`, after: { read_only: true } }); // never the key
}
export async function removeStripeKey(a: Actor): Promise<void> {
  await requireAdmin(a);
  const c = await own(a);
  if (!c) throw new AccountError('No Stripe key is saved for this business.');
  await clearCredentials(a.dal, c.id);
  await revoke(a, c.id);
  await appendAudit(a.dal, { actor: a.profileId, action: 'accounting.stripe_key_removed', entity: `connection:${c.id}` });
}

export async function syncStripe(a: Actor, env: Env = process.env, net: FetchOpts = {}): Promise<{ added: number; seen: number; skipped: number }> {
  const key = await keyFor(a, env), bad = keyProblem(key);
  if (bad) throw new AccountError(bad);
  let after: string | undefined, added = 0, seen = 0, skipped = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await netFetch(`${baseUrl('STRIPE_API_URL', 'https://api.stripe.com', env)}/v1/balance_transactions?limit=${PAGE_SIZE}&expand[]=data.source${after ? `&starting_after=${encodeURIComponent(after)}` : ''}`,
      { headers: { authorization: `Bearer ${key!.trim()}` } }, { env, ...net });
    if (res.status === 401 || res.status === 403) throw new AccountError('Stripe did not accept the key (or it may not read the balance history). Nothing was read.');
    if (!res.ok) throw new AccountError(`Stripe answered ${res.status}. Nothing more was read.`);
    const j = (await res.json()) as { data?: Txn[]; has_more?: boolean };
    for (const t of j.data ?? []) {
      seen++;
      const kind = KIND[t.type];
      if (!kind || typeof t.amount !== 'number' || !t.currency || !t.id) { skipped++; continue; }
      const base = { currency: t.currency, occurredOn: day(t.created), note: t.description?.slice(0, 120), source: `stripe:${t.id}`, by: 'system:stripe', party: referenceIn(t) ?? undefined };
      if (await addMoney(a, { ...base, kind, amountMinor: Math.abs(t.amount), extId: t.id })) added++; // Stripe already gives minor units
      if (kind === 'payment_in' && (t.fee ?? 0) > 0 && await addMoney(a, { ...base, kind: 'fee', amountMinor: t.fee!, extId: `${t.id}:fee` })) added++;
    }
    after = j.data?.at(-1)?.id;
    if (!j.has_more || !after) break;
  }
  await appendAudit(a.dal, { actor: 'agent:accounting', action: 'accounting.stripe_read', entity: `tenant:${a.dal.tenantId}`, after: { added, seen, skipped } });
  return { added, seen, skipped };
}

// --- the signed webhook (Session 30) ---------------------------------------------------------------
// Stripe tells the platform "something happened"; the platform does not believe the message, it only uses it as a reason to read the payment history again with the read-only key.
// So the message needs nothing but a valid signature (the signing secret the admin pasted, sealed like the key) and carries no figure that is ever used.
const TOLERANCE_S = 300;
export function verifyStripeSignature(raw: string, header: string | undefined, secret: string, nowMs = Date.now()): boolean {
  const parts = Object.fromEntries((header ?? '').split(',').map((p) => p.trim().split('=') as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1 || Math.abs(nowMs / 1000 - t) > TOLERANCE_S) return false;
  const want = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return want.length === parts.v1.length && timingSafeEqual(Buffer.from(want), Buffer.from(parts.v1));
}
const ownHook = async (a: Actor) => (await a.dal.find<{ id: string }>('integration_connections', { provider: 'stripe_webhook', status: 'connected' }))[0];
export async function hasWebhookSecret(a: Actor): Promise<boolean> { return !!(await ownHook(a)); }
export async function saveWebhookSecret(a: Actor, secret: string): Promise<void> {
  await requireAdmin(a);
  if (!(await accountingOn(a))) throw new AccountError(OFF);
  if (!/^whsec_[A-Za-z0-9]{16,}$/.test(secret.trim())) throw new AccountError('A Stripe signing secret starts with whsec_. Copy it from the endpoint you made in Stripe.');
  const have = await ownHook(a), id = have?.id ?? await open(a.dal, a.profileId, 'stripe_webhook', ['read']);
  await putCredentials(a.dal, id, { kind: 'password', password: secret.trim() });
  await appendAudit(a.dal, { actor: a.profileId, action: 'accounting.stripe_webhook_saved', entity: `connection:${id}` }); // never the secret
}
export async function removeWebhookSecret(a: Actor): Promise<void> {
  await requireAdmin(a);
  const c = await ownHook(a);
  if (!c) throw new AccountError('No signing secret is saved for this business.');
  await clearCredentials(a.dal, c.id);
  await revoke(a, c.id);
  await appendAudit(a.dal, { actor: a.profileId, action: 'accounting.stripe_webhook_removed', entity: `connection:${c.id}` });
}
// Returns true when the message was genuine (so Stripe stops resending) and a read was started; false when it was not signed with this business's secret.
export async function acceptStripeWebhook(a: Actor, raw: string, header: string | undefined, then: () => Promise<unknown>, nowMs = Date.now()): Promise<boolean> {
  const c = await ownHook(a), creds = c ? await getCredentials(a.dal, c.id).catch(() => null) : null;
  if (creds?.kind !== 'password' || !verifyStripeSignature(raw, header, creds.password, nowMs)) return false;
  await appendAudit(a.dal, { actor: 'system:stripe', action: 'accounting.stripe_webhook', entity: `connection:${c!.id}`, after: { read_now: true } });
  await then();
  return true;
}
