import { AccountError } from '../accounts/accounts.ts';
import type { Net } from './integrations.ts';

// The one real network client (Session 13A). Every outbound HTTP request and every mail-server socket goes through `checkHost`.
// NET_MODE=offline is the "take everything offline" guard: only hosts in NET_ALLOW_HOSTS (comma separated, e.g. a customer's own
// mail server) may be reached. Base URLs for hosted services come from the environment and default to the hosted services.
type Env = Record<string, string | undefined>;

export function checkHost(host: string, env: Env = process.env): void {
  if (env.NET_MODE !== 'offline') return;
  const allowed = (env.NET_ALLOW_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!allowed.includes(host.toLowerCase())) throw new AccountError(`Offline mode is on: ${host} is not on the allow-list.`);
}

export const baseUrl = (name: string, fallback: string, env: Env = process.env) => (env[name] || fallback).replace(/\/+$/, '');

export interface FetchOpts { env?: Env; fetch?: typeof fetch; timeoutMs?: number; retries?: number; backoffMs?: number }

// Timeouts and bounded retries (network errors, 429 and 5xx only). Errors name the host and status, never the URL, headers or body,
// so a token in any of them cannot reach a log.
export async function netFetch(url: string, init: RequestInit = {}, o: FetchOpts = {}): Promise<Response> {
  const host = new URL(url).hostname;
  checkHost(host, o.env);
  const retries = o.retries ?? 2;
  let why = 'failed';
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await (o.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(o.timeoutMs ?? 15000) });
      if (r.status !== 429 && r.status < 500) return r;
      why = `answered ${r.status}`;
    } catch { why = 'could not be reached'; }
    if (i < retries) await new Promise((ok) => setTimeout(ok, (o.backoffMs ?? 500) * 2 ** i));
  }
  throw new AccountError(`${host} ${why}.`);
}

// For the Net interface: the caller supplies the full request. ponytail: JSON in, JSON out; add streaming when a file download needs it (13B).
export const httpNet = (o: FetchOpts = {}): Net => ({
  async request(_provider, _op, payload) {
    const { url, init } = payload as { url: string; init?: RequestInit };
    const r = await netFetch(url, init, o);
    if (!r.ok) throw new AccountError(`${new URL(url).hostname} answered ${r.status}.`);
    return r.json();
  },
});
