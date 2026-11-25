import { canRender } from '../artifacts/render.ts';
import { isEnabled } from '../config/flags.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { smtpSender } from '../web/digest.ts';
import { listConnections } from './integrations.ts';
import { listWorkplace } from './files.ts';
import { listMailboxes } from './mailbox.ts';
import { keysSet } from '../marketing/connections.ts';
import { hasOwnKey, keyProblem } from '../accounting/stripe.ts';
import { computerOf, hasConnectorKey } from '../connector/hub.ts';

// What the business is connected to, and how each connection is doing (founder, 16 Nov 2026): one list near the top of Settings. Every state is read from what is really set up and really last happened,
// never assumed: a mailbox with an error says so, a switch that is off says it is off, a service the host has not set up says nobody has. No secret is ever shown, only whether it is there.
export type ConnectorState = 'connected' | 'attention' | 'off' | 'not_set_up';
export interface Connector { id: string; name: string; label?: string; state: ConnectorState; detail: { key: string; params?: Record<string, string> } | null; href?: string }

const has = (v: string | undefined) => !!v?.trim();
const row = (id: string, state: ConnectorState, detail: Connector['detail'] = null, extra: Partial<Connector> = {}): Connector => ({ id, name: `conn.name.${id}`, state, detail, ...extra });
const ORDER: Record<ConnectorState, number> = { attention: 0, connected: 1, off: 2, not_set_up: 3 };

export async function connectorStatuses(dal: TenantDal, env: Record<string, string | undefined> = process.env): Promise<Connector[]> {
  const out: Connector[] = [];
  const model = (has(env.OPENROUTER_API_KEY) || has(env.LLM_BASE_URL)) && has(env.LLM_MODEL);
  out.push(model ? row('model', 'connected', { key: 'conn.d.model', params: { model: env.LLM_MODEL!.trim().slice(0, 60) } }) : row('model', 'not_set_up', { key: 'conn.d.modelMissing' }));
  out.push(has(env.TYPESAFE_API_KEY) ? row('jev', 'connected') : row('jev', 'not_set_up', { key: 'conn.d.jevMissing' }));

  // Mailboxes and files, one row each: a connection with an error is the one that needs a person.
  const boxes = await listMailboxes(dal).catch(() => []);
  if (!boxes.length) out.push(row('mailbox', 'not_set_up', { key: 'conn.d.mailboxNone' }));
  for (const m of boxes) {
    const err = (m as { last_error?: string | null }).last_error;
    out.push(row('mailbox', m.status !== 'connected' ? 'attention' : err ? 'attention' : 'connected', err ? { key: 'conn.d.error', params: { error: err.slice(0, 120) } } : m.status !== 'connected' ? { key: 'conn.d.revoked' } : null, { label: m.username }));
  }
  for (const w of await listWorkplace(dal).catch(() => [])) {
    const err = (w as { last_error?: string | null }).last_error;
    out.push(row('files', w.status !== 'connected' || err ? 'attention' : 'connected', err ? { key: 'conn.d.error', params: { error: err.slice(0, 120) } } : null, { label: w.username }));
  }

  // Sending: off until an admin switches it on; on is only useful if something can send.
  const sending = await isEnabled(dal, 'third_party_send'), canSend = !!smtpSender(env) || boxes.some((m) => m.status === 'connected');
  out.push(!sending ? row('sending', 'off', { key: 'conn.d.sendingOff' }) : canSend ? row('sending', 'connected', { key: 'conn.d.sendingOn' }) : row('sending', 'attention', { key: 'conn.d.sendingNoWay' }));
  out.push(smtpSender(env) && has(env.PUBLIC_BASE_URL ?? env.OAUTH_REDIRECT_BASE_URL) ? row('digest', 'connected') : row('digest', 'not_set_up', { key: 'conn.d.digestMissing' }));

  // The helpers' own browser and computer.
  const machines = has(env.E2B_API_KEY), portals = await isEnabled(dal, 'machine_portals'), computer = await isEnabled(dal, 'machine_computer');
  out.push(!machines ? row('machines', 'not_set_up', { key: 'conn.d.machinesMissing' }, { href: '/settings/portals' }) : !portals && !computer ? row('machines', 'off', { key: 'conn.d.machinesOff' }, { href: '/settings/portals' }) : row('machines', 'connected', { key: portals && computer ? 'conn.d.machinesBoth' : 'conn.d.machinesSome' }, { href: '/settings/portals' }));
  // Diagrams and PDFs are drawn by a browser on this machine; without one only the text forms can be made.
  out.push(canRender() ? row('drawing', 'connected') : row('drawing', 'not_set_up', { key: 'conn.d.drawingMissing' }));
  out.push(has(env.STT_API_KEY) ? row('voice', 'connected') : row('voice', 'not_set_up', { key: 'conn.d.voiceMissing' }));
  out.push(has(env.GOOGLE_CLIENT_ID) && has(env.GOOGLE_CLIENT_SECRET) && has(env.OAUTH_REDIRECT_BASE_URL) ? row('google', 'connected', { key: 'conn.d.googleReady' }) : row('google', 'not_set_up', { key: 'conn.d.googleMissing' }));
  // Marketing channels: keys are set on the host (.env.example); without them posts are prepared and a person posts them.
  out.push(keysSet('facebook_post', env) ? row('meta', 'connected', { key: 'conn.d.metaReady' }) : row('meta', 'not_set_up', { key: 'conn.d.metaMissing' }));
  out.push(keysSet('google_business_post', env) || keysSet('google_search_ad', env) ? row('gmarketing', 'attention', { key: 'conn.d.gmarketingReady' }) : row('gmarketing', 'not_set_up', { key: 'conn.d.gmarketingMissing' }));
  // Payments (accounting helper): read only; a key that could move money is refused, and says so here.
  const ownKey = await hasOwnKey({ dal } as never).catch(() => false);
  out.push(ownKey ? (await isEnabled(dal, 'accounting') ? row('stripe', 'connected', { key: 'conn.d.stripeReady' }) : row('stripe', 'off', { key: 'conn.d.stripeOff' })) : !has(env.STRIPE_API_KEY) ? row('stripe', 'not_set_up', { key: 'conn.d.stripeMissing' }) : keyProblem(env.STRIPE_API_KEY) ? row('stripe', 'attention', { key: 'conn.d.stripeRefused' }) : !(await isEnabled(dal, 'accounting')) ? row('stripe', 'off', { key: 'conn.d.stripeOff' }) : row('stripe', 'connected', { key: 'conn.d.stripeReady' }));
  // The owner's own computer (desktop app): connected only while its socket is open; a key with no computer on is something to notice, not an error.
  const pc = computerOf(dal.tenantId);
  out.push(pc ? row('desk', 'connected', { key: 'conn.d.deskOn', params: { n: String(pc.folders.length) } }, { href: '/settings#computer' }) : (await hasConnectorKey(dal).catch(() => false)) ? row('computer', 'off', { key: 'conn.d.deskOff' }, { href: '/settings#computer' }) : row('computer', 'not_set_up', { key: 'conn.d.deskNone' }, { href: '/settings#computer' }));
  out.push(await isEnabled(dal, 'whatsapp') ?row('whatsapp', 'not_set_up', { key: 'conn.d.whatsappHold' }) : row('whatsapp', 'off', { key: 'conn.d.whatsappHold' }));

  // Other connections an admin made (a web page allow-list, and so on).
  for (const c of await listConnections(dal).catch(() => [])) {
    if (['mailbox', 'google_workspace', 'microsoft_365', 'stripe'].includes(c.provider)) continue; // shown above, with their own state
    out.push(row('other', c.status === 'connected' ? 'connected' : c.status === 'error' ? 'attention' : 'off', null, { label: c.provider.replace(/_/g, ' ') }));
  }
  return out.map((c, i) => ({ c, i })).sort((x, y) => ORDER[x.c.state] - ORDER[y.c.state] || x.i - y.i).map((x) => x.c);
}
