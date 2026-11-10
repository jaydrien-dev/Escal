import { createHash, randomBytes } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { sha256 } from '../accounts/crypto.ts';
import { appendAudit } from '../audit/audit.ts';
import { netFetch, type FetchOpts } from './net.ts';
import { seal, unseal, type Credentials } from './secrets.ts';

// Authorisation code with PKCE for Google and Microsoft mailboxes (Session 13A). Admin only. The `state` is random, bound to the
// tenant and the admin who started it, works once, and expires; only its hash is stored. Tokens never appear in an error or the audit log.
// Scopes: IMAP sign-in needs these exact scopes; Google offers no narrower one for IMAP (the reader itself only ever reads, see imap.ts).
export const OAUTH = {
  google: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'https://mail.google.com/', host: 'imap.gmail.com', extra: { access_type: 'offline', prompt: 'consent' } },
  microsoft: { auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', scope: 'https://outlook.office.com/IMAP.AccessAsUser.All offline_access', host: 'outlook.office365.com', extra: {} },
} as const;
export type OAuthProvider = keyof typeof OAUTH;

// Workplace files and calendar (Session 13B). Read-only scopes by default; the write scopes are asked for only when the admin says saving is
// wanted (each save still needs an approval first, and sends nothing while third_party_send is OFF).
// 'all' is one consent for mail, files and calendar together (founder, 10 Nov 2026), read-only; it makes one mailbox and one files account.
export type Purpose = 'mail' | 'workplace' | 'workplace_write' | 'all';
const G = 'https://www.googleapis.com/auth/';
export const WORKPLACE = {
  google: { read: [`${G}drive.readonly`, `${G}calendar.readonly`], write: [`${G}drive.file`, `${G}calendar.events`], names: { read: ['drive.readonly', 'calendar.readonly'], write: ['drive.file', 'calendar.events'] } },
  microsoft: { read: ['Files.Read.All', 'Sites.Read.All', 'Calendars.Read', 'offline_access'], write: ['Files.ReadWrite', 'Calendars.ReadWrite'], names: { read: ['Files.Read.All', 'Calendars.Read'], write: ['Files.ReadWrite', 'Calendars.ReadWrite'] } },
} as const;
export const scopeOf = (p: OAuthProvider, purpose: Purpose) => purpose === 'mail' ? OAUTH[p].scope
  : purpose === 'all' ? [...new Set([...OAUTH[p].scope.split(' '), ...WORKPLACE[p].read])].join(' ')
  : [...WORKPLACE[p].read, ...(purpose === 'workplace_write' ? WORKPLACE[p].write : [])].join(' ');
const group = (p: Purpose) => (p === 'mail' ? 'mail' : p === 'all' ? 'all' : 'workplace');
export const isOAuthProvider = (p: string): p is OAuthProvider => p in OAUTH;

type Env = Record<string, string | undefined>;
const MAX_AGE_MS = 10 * 60 * 1000;
const refused = () => new AccountError('This sign-in link is not valid. Start again from Settings.');

function config(p: OAuthProvider, env: Env, purpose: Purpose = 'mail') {
  const K = p.toUpperCase(), id = env[`${K}_CLIENT_ID`], secret = env[`${K}_CLIENT_SECRET`], base = env.OAUTH_REDIRECT_BASE_URL;
  if (!id || !secret || !base) throw new AccountError(`Sign-in with ${p === 'google' ? 'Google' : 'Microsoft'} is not set up yet.`);
  return { id, secret, redirect: `${base.replace(/\/+$/, '')}/settings/${purpose === 'mail' ? 'mailboxes' : purpose === 'all' ? 'connect' : 'workplace'}/oauth/callback`, auth: env[`${K}_AUTH_URL`] || OAUTH[p].auth, token: env[`${K}_TOKEN_URL`] || OAUTH[p].token };
}

export async function startOAuth(a: Actor, p: OAuthProvider, username: string, env: Env = process.env, purpose: Purpose = 'mail'): Promise<string> {
  await requireAdmin(a);
  const c = config(p, env, purpose);
  if (!/^[^\s@]+@[^\s@]+$/.test(username)) throw new AccountError('Enter the mailbox address.');
  const state = randomBytes(32).toString('base64url'), verifier = randomBytes(48).toString('base64url');
  await a.dal.insert('oauth_states', { state_hash: sha256(state), profile_id: a.profileId, provider: p, username, purpose, verifier: seal(verifier, a.dal.tenantId, env) });
  await appendAudit(a.dal, { actor: a.profileId, action: purpose === 'mail' ? 'mailbox.oauth_started' : purpose === 'all' ? 'connect.oauth_started' : 'workplace.oauth_started', entity: `oauth:${p}`, after: { provider: p, username, purpose } });
  const q = new URLSearchParams({
    client_id: c.id, redirect_uri: c.redirect, response_type: 'code', scope: scopeOf(p, purpose), state, login_hint: username,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...OAUTH[p].extra,
  });
  return `${c.auth}?${q}`;
}

async function tokens(p: OAuthProvider, form: Record<string, string>, o: FetchOpts): Promise<Pick<Extract<Credentials, { kind: 'oauth' }>, 'access_token' | 'expires_at'> & { refresh_token?: string }> {
  const env = o.env ?? process.env, c = config(p, env);
  const r = await netFetch(c.token, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...form }),
  }, o);
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!r.ok || !j.access_token) throw new AccountError('The provider refused the sign-in.');
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in ?? 3600) * 1000 };
}

// The provider sent the admin back with a code and the state. Every failure looks the same from outside.
export async function redeem(a: Actor, code: string, state: string, o: FetchOpts = {}, want: 'mail' | 'workplace' | 'all' = 'mail'): Promise<{ provider: OAuthProvider; username: string; purpose: Purpose; creds: Extract<Credentials, { kind: 'oauth' }> }> {
  await requireAdmin(a);
  const env = o.env ?? process.env;
  const [row] = state ? await a.dal.find<{ profile_id: string; provider: string; username: string; verifier: string; purpose: Purpose; created_at: Date }>('oauth_states', { state_hash: sha256(state) }) : [];
  if (!row || row.profile_id !== a.profileId || !isOAuthProvider(row.provider) || group(row.purpose) !== want || Date.now() - new Date(row.created_at).getTime() > MAX_AGE_MS) throw refused();
  if (!(await a.dal.update('oauth_states', { used_at: new Date().toISOString() }, { state_hash: sha256(state), used_at: null }))) throw refused(); // works once
  const t = await tokens(row.provider, {
    grant_type: 'authorization_code', code, redirect_uri: config(row.provider, env, row.purpose).redirect, code_verifier: unseal(row.verifier, a.dal.tenantId, env),
  }, o);
  if (!t.refresh_token) throw new AccountError('The provider did not allow long-term access. Start again and allow it.');
  return { provider: row.provider, username: row.username, purpose: row.purpose, creds: { kind: 'oauth', access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at } };
}

// Microsoft gives a token for one service at a time (mail or files). When one sign-in covered both, each connection names the scopes it needs here
// and gets a token for those. Google's one token covers all of them.
export async function refresh(p: OAuthProvider, c: Extract<Credentials, { kind: 'oauth' }>, o: FetchOpts = {}, scope?: string): Promise<Extract<Credentials, { kind: 'oauth' }>> {
  const t = await tokens(p, { grant_type: 'refresh_token', refresh_token: c.refresh_token, ...(scope && p === 'microsoft' ? { scope } : {}) }, o);
  return { kind: 'oauth', access_token: t.access_token, refresh_token: t.refresh_token ?? c.refresh_token, expires_at: t.expires_at };
}
