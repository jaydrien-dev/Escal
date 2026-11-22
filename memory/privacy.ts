import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';

// Privacy rules (founder, 5 Nov 2026): what memory must never hold. Two layers.
//  1. Built in. Harmful content is always on. Confidential data is on by default; an admin can switch a category off
//     (a business may need client phone numbers or delivery addresses).
//  2. The organisation's own rules, typed in plain words.
// Jev makes the call (a typed classification). A kept-out item is not stored at all, and nothing says it was: the platform
// behaves as if it never saw it. The audit log records only the category, never the value. Where Jev cannot tell, a
// person decides through the normal approval, and nothing is accepted automatically.

// THE SWITCH (founder, 15 Nov 2026: "remove all the privacy settings... we start from no guardrails first, then add privacy things as we go along"). OFF unless PRIVACY_RULES=1.
// Off means: no content check on what memory takes in, nothing is hidden because it was marked restricted, and uploaded documents and prices are no longer admins-only. The code, the rules page and
// the data stay, so each piece can be switched back on later. Not part of this switch (these are security, not privacy settings): who may approve, sign-in and two-step, the audit log, one business never
// seeing another, and the last-admin rule.
export const privacyOn = () => process.env.PRIVACY_RULES === '1';
/** A memory item that privacy hides from some people: only when the privacy rules are on. */
export const hiddenByPrivacy = (i: { restricted?: boolean | null }) => privacyOn() && !!i.restricted;

export const ALWAYS: Record<string, string> = {
  drugs: 'Illegal drugs, or buying, selling or using them',
  sexual: 'Sexual or adult content',
};
export const SWITCHABLE: Record<string, string> = {
  bank: 'Bank account numbers, card numbers or other payment account details',
  phone: 'Phone numbers',
  address: 'Street, home or delivery addresses',
  figures: "The company's own confidential information, in numbers or in words: revenue, profit, salaries, balances, debts, internal plans or private discussions (not the prices of things it buys or sells)",
  id_numbers: 'Personal identity numbers, such as an ID card, passport or tax number',
};
const ALLOWED = 'Ordinary business information that none of the other options describe';

export interface Rule { id: string; rule: string; active: boolean; created_by: string }
export const listRules = (a: Actor) => a.dal.find<Rule>('privacy_rules');

export async function switchedOff(a: Actor): Promise<string[]> {
  return (((await getOrganisation(a))?.settings ?? {}) as { privacy_off?: string[] }).privacy_off ?? [];
}

// Admin only. `off` lists the confidential categories to switch off; the always-on ones cannot be.
export async function setCategories(a: Actor, off: string[]): Promise<void> {
  await requireAdmin(a);
  const bad = off.find((k) => !(k in SWITCHABLE));
  if (bad) throw new AccountError('That privacy category cannot be switched off.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, privacy_off: [...new Set(off)].sort() } });
}

export async function addRule(a: Actor, text: string): Promise<string> {
  await requireAdmin(a);
  const rule = text.trim();
  if (!rule) throw new AccountError('Write the rule first.');
  if (rule.length > 300) throw new AccountError('That rule is too long. Keep it under 300 characters.');
  const id = randomUUID();
  await a.dal.insert('privacy_rules', { id, rule, created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'privacy.rule_added', entity: `privacy_rule:${id}`, after: { rule } });
  return id;
}

// A rule is switched off, never deleted.
export async function removeRule(a: Actor, id: string): Promise<void> {
  await requireAdmin(a);
  if (!(await a.dal.update('privacy_rules', { active: false }, { id, active: true }))) throw new AccountError('No such rule.');
  await appendAudit(a.dal, { actor: a.profileId, action: 'privacy.rule_removed', entity: `privacy_rule:${id}` });
}

// The question Jev is asked: ordinary information, or one of the rules that is on. Shared with the accuracy check (evals/routing.ts).
export function privacyQuestion(off: string[], custom: { rule: string }[] = []): JevQuestion {
  const criteria: Record<string, string> = { allowed: ALLOWED, ...ALWAYS };
  for (const [k, v] of Object.entries(SWITCHABLE)) if (!off.includes(k)) criteria[k] = v;
  custom.forEach((r, i) => { criteria[`custom_${i}`] = `Anything this organisation has ruled out: "${r.rule}"`; });
  return { type: 'choice', instructions: 'Is this information allowed in the business memory, or does one of the privacy rules cover it?', criteria };
}

export type Screen = { verdict: 'allowed' } | { verdict: 'blocked'; by: string } | { verdict: 'unsure'; reason: string };
export interface Screenable { type: string; entity_key?: string | null; field?: string | null; value?: unknown; unit?: string | null; currency?: string | null; text?: string }

// One Jev question with every rule that applies as an option. The value goes to Jev but not into the log: the audit trail
// and Jev's record keep only what kind of thing it was.
export async function screen(a: Actor, jev: Jev, item: Screenable): Promise<Screen> {
  if (!privacyOn()) return { verdict: 'allowed' }; // no content check while the privacy rules are off
  const custom = (await listRules(a)).filter((r) => r.active);
  const q = privacyQuestion(await switchedOff(a), custom);
  const d = await decide(a, jev, 'classification', q, item, { type: item.type });
  if (!d.ok) return { verdict: 'unsure', reason: d.reason };
  if (d.label === 'allowed') return { verdict: 'allowed' };
  return { verdict: 'blocked', by: d.label.startsWith('custom_') ? `rule:${custom[Number(d.label.slice(7))].id}` : d.label };
}

// What the log says about something kept out: the kind and where it came from. Not the value, not its key or field.
export const logWithheld = (a: Actor, actor: string, by: string, source: string) =>
  appendAudit(a.dal, { actor, action: 'memory.withheld', entity: `source:${source}`, after: { by }, source });

// After a rule is added or a category switched on: look again at what memory already holds. Anything now covered is taken out
// of use at once (status 'withheld'; never listed, searched or used) and its open Inbox cards are closed.
// ponytail: one Jev call per item, run inside the request. Batch or queue it when a tenant holds thousands of items.
// A rule switched off does not bring such items back; they were treated as never seen, so they are added again.
export async function rescan(a: Actor, jev: Jev): Promise<number> {
  await requireAdmin(a);
  let hidden = 0;
  const items = await a.dal.find<{ id: string; type: string; entity_key: string | null; field: string | null; value: unknown; unit: string | null; currency: string | null; source_reference: string; status: string }>('memory_items');
  for (const i of items.filter((x) => ['proposed', 'current', 'conflict'].includes(x.status))) {
    const s = await screen(a, jev, i);
    if (s.verdict !== 'blocked') continue;
    await a.dal.update('memory_items', { status: 'withheld' }, { id: i.id });
    for (const row of await a.dal.find<{ id: string }>('inbox_items', { memory_item_id: i.id, status: 'open' })) {
      await a.dal.update('inbox_items', { status: 'resolved', resolution: 'withheld', decided_by: a.profileId, decided_at: new Date().toISOString() }, { id: row.id });
    }
    await appendAudit(a.dal, { actor: 'system', action: 'memory.withheld', entity: `memory_item:${i.id}`, after: { by: s.by, rescan: true }, source: i.source_reference });
    hidden++;
  }
  return hidden;
}
