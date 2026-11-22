import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { isEnabled, setFlag } from '../config/flags.ts';
import { getCredentials, putCredentials } from '../integrations/secrets.ts';

// Portals (founder, 13 Nov 2026): websites the business uses that have no API. An admin adds one with its login; the login is sealed (CREDENTIAL_KEY, bound to the
// organisation), never shown again and never written to the audit log. Helpers may then use it through a temporary cloud computer; a person confirms any button that sends, pays, orders, deletes or closes something. Admin-only throughout, and the
// whole feature is OFF until an admin turns on `machine_portals`: typing the login into a cloud computer run by another company is a third-party step.
const fail = (m: string): never => { throw new AccountError(m); };

export interface Portal { id: string; connection_id: string; name: string; url: string; username: string; extra_origins: string[]; status: 'approved' | 'paused' | 'retired'; created_by: string; created_at: string }
export interface Recipe { id: string; portal_id: string; name: string; goal: string; steps: unknown; files_expected: number; params: unknown; status: 'proposed' | 'approved' | 'broken' | 'retired'; source_run_id: string | null; approved_by: string | null; runs: number; failures: number; last_ok_at: string | null; created_at: string }

export const portalsOn = (a: Actor) => isEnabled(a.dal, 'machine_portals');
export async function setPortalsOn(a: Actor, on: boolean): Promise<void> { await requireAdmin(a); await setFlag(a.dal, 'machine_portals', on, a.profileId); }

export const listPortals = async (a: Actor) => (await a.dal.find<Portal>('portals')).sort((x, y) => x.name.localeCompare(y.name));

export async function getPortal(a: Actor, idOrName: string): Promise<Portal> {
  const all = await a.dal.find<Portal>('portals');
  const p = all.find((x) => x.id === idOrName) ?? all.find((x) => x.name.toLowerCase() === idOrName.trim().toLowerCase());
  return p ?? fail('There is no portal with that name.');
}

/** Adds a portal. Any member may (founder, 13 Nov 2026). The site must be https (a login must not travel in the clear); the person confirms they understand where the login is typed. */
export async function addPortal(a: Actor, i: { name: string; url: string; username: string; password: string; extraOrigins?: string[]; understood: boolean }): Promise<Portal> {
  if (!i.understood) fail('Confirm that you understand the login will be typed inside a temporary cloud computer.');
  const name = i.name.trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!name) fail('Give the portal a name.');
  let u: URL;
  try { u = new URL(i.url.trim()); } catch { return fail('That is not a web address.'); }
  if (u.protocol !== 'https:' && !(process.env.ALLOW_HTTP_PORTALS === '1' && u.protocol === 'http:')) fail('Only https addresses can be used: a login must not travel in the clear.');
  if (!i.username.trim() || !i.password) fail('Give the username and the password.');
  const extra = [...new Set((i.extraOrigins ?? []).map((x) => { try { return new URL(x).origin; } catch { return fail(`"${x}" is not a web address.`); } }))];
  if ((await a.dal.find<Portal>('portals')).some((p) => p.name.toLowerCase() === name.toLowerCase() && p.status !== 'retired')) fail('A portal with that name already exists.');
  const id = randomUUID(), connection_id = randomUUID();
  await putCredentials(a.dal, connection_id, { kind: 'password', password: i.password });
  await a.dal.insert('portals', { id, connection_id, name, url: u.toString(), username: i.username.trim(), extra_origins: extra, status: 'approved', created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'portal.added', entity: `portal:${id}`, after: { name, url: u.origin, username: i.username.trim() } }); // never the password
  return (await a.dal.find<Portal>('portals', { id }))[0];
}

export async function setPortalStatus(a: Actor, id: string, status: 'approved' | 'paused' | 'retired'): Promise<void> {
  if (status === 'retired') await requireAdmin(a); // anyone can pause or resume (a brake); retiring is an admin's
  const p = await getPortal(a, id);
  await a.dal.update('portals', { status }, { id: p.id });
  await appendAudit(a.dal, { actor: a.profileId, action: `portal.${status === 'approved' ? 'resumed' : status}`, entity: `portal:${p.id}`, before: { status: p.status }, after: { status } });
}

/** The login, only for the runner. Plain text leaves here only to be typed by the platform into the sandbox. A portal added from a chat may have none yet. */
export async function loginOf(a: Actor, p: Portal): Promise<{ username: string; password: string; fields?: { label: string; value: string }[] }> {
  const c = await getCredentials(a.dal, p.connection_id);
  if (!c || c.kind !== 'password') return fail('The stored login for this portal is missing. Add the portal again.');
  return { username: p.username, password: c.password, ...(c.fields?.length ? { fields: c.fields } : {}) };
}
export const hasLogin = (l: { password: string; fields?: unknown[] }) => !!l.password || !!l.fields?.length;

/** A site named in a chat: the portal for it, made now if there is none (with no login yet; the agent asks for it in a form when the site wants one). */
export async function ensureSitePortal(a: Actor, rawUrl: string): Promise<Portal> {
  let u: URL;
  try { u = new URL(rawUrl.trim().startsWith('http') ? rawUrl.trim() : `https://${rawUrl.trim()}`); } catch { return fail('That is not a web address.'); }
  if (u.protocol !== 'https:' && !(process.env.ALLOW_HTTP_PORTALS === '1' && u.protocol === 'http:')) fail('Only https addresses can be used.');
  const all = await a.dal.find<Portal>('portals');
  const same = all.find((p) => p.status !== 'retired' && new URL(p.url).origin === u.origin);
  if (same) return same;
  const id = randomUUID(), connection_id = randomUUID(), taken = new Set(all.map((p) => p.name.toLowerCase()));
  let name = u.hostname.replace(/^www\./, ''); for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${u.hostname.replace(/^www\./, '')} ${n}`;
  await putCredentials(a.dal, connection_id, { kind: 'password', password: '' });
  await a.dal.insert('portals', { id, connection_id, name, url: u.toString(), username: '', extra_origins: [], status: 'approved', created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'portal.added', entity: `portal:${id}`, after: { name, url: u.origin, from: 'chat' } });
  return (await a.dal.find<Portal>('portals', { id }))[0];
}

/** Keeps what a person typed into a sign-in form (they ticked "remember"), sealed. Only called after the site accepted it. */
export async function saveLogin(a: Actor, p: Portal, fields: { label: string; value: string; secret: boolean }[]): Promise<void> {
  const secret = fields.find((f) => f.secret)?.value ?? '';
  await putCredentials(a.dal, p.connection_id, { kind: 'password', password: secret, fields: fields.map((f) => ({ label: f.label, value: f.value })) });
  const user = fields.find((f) => !f.secret)?.value;
  if (user && user !== p.username) await a.dal.update('portals', { username: user }, { id: p.id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'portal.login_saved', entity: `portal:${p.id}`, after: { boxes: fields.map((f) => f.label) } }); // the names of the boxes, never what was typed
}

// --- recipes ----------------------------------------------------------------------------------------------------------------------------

export const listRecipes = async (a: Actor, portalId?: string) => (await a.dal.find<Recipe>('portal_recipes', portalId ? { portal_id: portalId } : {})).sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at));

/** A member approves a recipe a run proposed (or retires one). Until then it is never used. */
export async function decideRecipe(a: Actor, id: string, decision: 'approve' | 'retire'): Promise<void> {
  const [r] = await a.dal.find<Recipe>('portal_recipes', { id });
  if (!r) fail('There is no such recipe.');
  const status = decision === 'approve' ? 'approved' : 'retired';
  await a.dal.update('portal_recipes', decision === 'approve' ? { status, approved_by: a.profileId, approved_at: new Date().toISOString(), failures: 0 } : { status }, { id });
  await appendAudit(a.dal, { actor: a.profileId, action: `portal.recipe_${status}`, entity: `portal_recipe:${id}`, before: { status: r.status }, after: { status, name: r.name } });
}
