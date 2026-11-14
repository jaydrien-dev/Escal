import nodemailer from 'nodemailer';
import type { TenantDal } from '../tenancy/dal.ts';
import { checkHost, type FetchOpts } from './net.ts';
import { refresh, scopeOf, type OAuthProvider } from './oauth.ts';
import { getCredentials, putCredentials } from './secrets.ts';

// Mail out from the business's OWN connected mailbox (founder, 15 Nov 2026), so there is no separate mail server to set up: it goes from the
// address the clients already know, lands in that mailbox's Sent folder and the replies come back to the same inbox where they are read.
// A Google sign-in already holds the permission (https://mail.google.com/); an app-password mailbox uses the same login on the provider's
// outgoing server. Nothing here decides to send: `deliver` in chat/session.ts calls it only after "Do it" with the send switch on.
export interface Outbox { send(m: { to: string; subject: string; text: string; replyTo?: string }): Promise<void> }
type Env = Record<string, string | undefined>;
export interface SendDeps { net?: FetchOpts; createTransport?: typeof nodemailer.createTransport }

// The outgoing server of the providers whose incoming server the platform already knows; others get smtp.<their domain> on 465.
export function smtpFor(incoming: string): { host: string; port: number; secure: boolean } {
  const h = incoming.toLowerCase();
  if (h.endsWith('office365.com')) return { host: 'smtp.office365.com', port: 587, secure: false };
  return { host: h.replace(/^imap\./, 'smtp.').replace(/^outlook\./, 'smtp.'), port: 465, secure: true };
}

export async function mailboxOutbox(dal: TenantDal, d: SendDeps = {}): Promise<Outbox | null> {
  const env: Env | undefined = d.net?.env;
  const [conn] = (await dal.find<{ id: string; status: string }>('integration_connections', { provider: 'mailbox' })).filter((c) => c.status === 'connected');
  if (!conn) return null;
  const [m] = await dal.find<{ auth: 'password' | OAuthProvider; host: string; username: string }>('mailboxes', { connection_id: conn.id });
  let creds = await getCredentials(dal, conn.id, env);
  if (!m || !creds) return null;
  if (creds.kind === 'oauth' && m.auth !== 'google') return null; // the Microsoft sign-in used here only covers reading
  const { host, port, secure } = smtpFor(m.host);
  return {
    async send(mail) {
      checkHost(host, env);
      let auth: { user: string; pass: string } | { type: 'OAuth2'; user: string; accessToken: string };
      if (creds!.kind === 'password') auth = { user: m.username, pass: creds!.password };
      else {
        if (creds!.expires_at < Date.now() + 60_000) { creds = await refresh('google', creds!, d.net, scopeOf('google', 'mail')); await putCredentials(dal, conn.id, creds, env); }
        auth = { type: 'OAuth2', user: m.username, accessToken: (creds as { access_token: string }).access_token };
      }
      const t = (d.createTransport ?? nodemailer.createTransport)({ host, port, secure, auth, connectionTimeout: 15_000, socketTimeout: 30_000 });
      await t.sendMail({ from: m.username, to: mail.to, subject: mail.subject, text: mail.text, replyTo: mail.replyTo });
    },
  };
}
