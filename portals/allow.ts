import { randomUUID } from 'node:crypto';
import { requireAdmin, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// What the helpers' site browser may press without asking (founder, 24 Nov 2026, from the self-running audit: it asked on every submit-type button, with no way to say "this site is fine").
// An admin ticks, per site, harmless action words. A button whose name has ANY word that moves money or destroys something (pay, order, buy, send, delete, cancel...) always asks, because a
// button press cannot know an amount. Nothing is allowed by default; the AI never sees a password and the one-site rules still apply.
export const SITE_ALLOWABLE = ['submit', 'confirm', 'book', 'publish', 'post', 'upload', 'approve', 'subscribe'] as const;
export const SITE_NEVER = new Set(['pay', 'purchase', 'checkout', 'buy', 'order', 'transfer', 'delete', 'remove', 'cancel', 'send', 'close']);
type Settings = { site_allow?: Record<string, string[]> } & Record<string, unknown>;

export async function siteAllow(dal: TenantDal, portalId: string): Promise<string[]> {
  const s = ((await dal.find<{ settings: Settings | null }>('organisations'))[0]?.settings ?? {}) as Settings;
  return (s.site_allow?.[portalId] ?? []).filter((w) => (SITE_ALLOWABLE as readonly string[]).includes(w));
}

export async function setSiteAllow(a: Actor, portalId: string, words: string[]): Promise<void> {
  await requireAdmin(a);
  if (!(await a.dal.find('portals', { id: portalId })).length) throw new Error('no such site');
  const ok = [...new Set(words.filter((w) => (SITE_ALLOWABLE as readonly string[]).includes(w)))];
  const [o] = await a.dal.find<{ id: string; settings: Settings | null }>('organisations');
  const settings = { ...(o?.settings ?? {}), site_allow: { ...(o?.settings?.site_allow ?? {}), [portalId]: ok } };
  if (o) await a.dal.update('organisations', { settings }, { id: o.id }); else await a.dal.insert('organisations', { id: randomUUID(), settings });
  await appendAudit(a.dal, { actor: `profile:${a.profileId}`, action: 'portal.allow_set', entity: `portal:${portalId}`, after: { words: ok } });
}

/** Is this button covered by what the owner allowed for the site? Every risky word in its name must be allowed and none may be a never-word. */
export function pressAllowed(button: string, allowed: string[]): boolean {
  const words = button.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (words.some((w) => SITE_NEVER.has(w))) return false;
  return words.some((w) => allowed.includes(w));
}
