import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { isEnabled } from '../config/flags.ts';

// Law and rules research (Session 19, founder 17 Nov 2026). A requirement is what a public page the helper really opened says, with that page's address, the day it was read and what is NOT known.
// The platform never states a rule itself, never says "compliant" (only a person confirms, in their own words), and a requirement with no opened page is refused.
export const OFF = 'Law and rules research is switched off. An admin can switch it on in Settings.';
export const complianceOn = (a: Actor) => isEnabled(a.dal, 'compliance');
export interface Requirement { id: string; country: string; topic: string; what: string; source_url: string; read_on: Date | string; not_known: string | null; status: 'unconfirmed' | 'confirmed' | 'dismissed'; decided_by: string | null; note: string | null; created_by: string }
export interface Flag { id: string; requirement_id: string; item: string; why: string; created_by: string }

/** Did the helper really open this page in this job? Compared without a trailing slash or a #fragment. */
const clean = (u: string) => u.trim().replace(/#.*$/, '').replace(/\/+$/, '');
export const openedPage = (opened: Iterable<string>, url: string) => [...opened].some((p) => /^https?:\/\//.test(p) && clean(p) === clean(url));

const day = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString()).slice(0, 10);

export async function addRequirement(a: Actor, o: { country: string; topic: string; what: string; sourceUrl: string; opened: Iterable<string>; notKnown?: string; by: string }): Promise<string> {
  if (!o.country.trim() || !o.topic.trim() || !o.what.trim()) throw new AccountError('A requirement needs a country, a topic and what the page says.');
  if (/\bcompl(?:iant|ies|y with)\b/i.test(o.what)) throw new AccountError('Say what the page asks, not whether the business meets it. Nothing here is called compliant.');
  if (!/^https?:\/\//.test(o.sourceUrl) || !openedPage(o.opened, o.sourceUrl)) throw new AccountError('The source must be the address of a public page you opened in this job.');
  const dup = (await a.dal.find<Requirement>('requirements', { country: o.country.trim(), topic: o.topic.trim(), source_url: o.sourceUrl })).find((r) => r.status !== 'dismissed');
  if (dup) throw new AccountError('That requirement from that page is already on the list.');
  const id = randomUUID(), read_on = new Date().toISOString().slice(0, 10);
  await a.dal.insert('requirements', { id, country: o.country.trim().slice(0, 60), topic: o.topic.trim().slice(0, 120), what: o.what.trim().slice(0, 1500), source_url: o.sourceUrl.slice(0, 500), read_on, not_known: o.notKnown?.trim().slice(0, 500) || null, created_by: o.by });
  await appendAudit(a.dal, { actor: o.by, action: 'requirement.added', entity: `requirement:${id}`, after: { country: o.country, topic: o.topic, read_on }, source: o.sourceUrl });
  return id;
}

export const listRequirements = async (a: Actor, country?: string) =>
  (await a.dal.find<Requirement>('requirements', country ? { country } : {})).filter((r) => r.status !== 'dismissed').sort((x, y) => x.country.localeCompare(y.country) || x.topic.localeCompare(y.topic));

// Confirmed or dismissed is a person's word (kept as the source), never the platform's.
export async function decideRequirement(a: Actor, id: string, to: 'confirmed' | 'dismissed', by: string, source: string, note?: string): Promise<void> {
  const [r] = await a.dal.find<Requirement>('requirements', { id });
  if (!r) throw new AccountError('No requirement has that id.');
  if (r.status !== 'unconfirmed') throw new AccountError(`That requirement is already ${r.status}.`);
  if (!(await a.dal.update('requirements', { status: to, decided_by: by, decided_at: new Date().toISOString(), note: note?.slice(0, 300) ?? null }, { id, status: 'unconfirmed' }))) throw new AccountError('That requirement changed meanwhile; look again.');
  await appendAudit(a.dal, { actor: by, action: `requirement.${to}`, entity: `requirement:${id}`, before: { status: 'unconfirmed' }, after: { status: to }, source });
}

// A flag points at a prepared item that may touch a requirement. It is not a ruling and blocks nothing; the item still waits for a person.
export async function addFlag(a: Actor, o: { requirementId: string; item: string; why: string; seen: Set<string>; by: string }): Promise<string> {
  const [r] = await a.dal.find<Requirement>('requirements', { id: o.requirementId });
  if (!r || r.status === 'dismissed') throw new AccountError('No requirement on the list has that id.');
  if (!o.seen.has(o.item)) throw new AccountError(`You cited ${o.item} but did not read it in this job.`);
  if (!o.why.trim()) throw new AccountError('Say in a line why this item may touch that requirement.');
  const id = randomUUID();
  await a.dal.insert('requirement_flags', { id, requirement_id: r.id, item: o.item, why: o.why.trim().slice(0, 300), created_by: o.by });
  await appendAudit(a.dal, { actor: o.by, action: 'requirement.flagged', entity: `requirement:${r.id}`, after: { item: o.item }, source: r.source_url });
  return id;
}

export const flagsFor = (a: Actor) => a.dal.find<Flag>('requirement_flags', {});
export const readDay = day;
