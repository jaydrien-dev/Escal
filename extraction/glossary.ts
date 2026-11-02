import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Tenant glossary (spec 11.2): abbreviations, local terms, mixed-language phrases.
// Who may add and review entries is an organisation setting: any employee (default) or admins only.
// Human entries apply at once. Agent entries wait for a human and are never applied on their own.
export interface Entry { id: string; term: string; meaning: string; language: string | null; origin: 'human' | 'agent'; status: 'proposed' | 'active' | 'rejected' }
interface NewEntry { term: string; meaning: string; language?: string }

const fail = (m: string): never => { throw new AccountError(m); };
const clean = (e: NewEntry) => {
  if (!e.term?.trim() || !e.meaning?.trim()) fail('a glossary entry needs a term and a meaning');
  return { term: e.term.trim(), meaning: e.meaning.trim(), language: e.language ?? null };
};

export type GlossaryAccess = 'any_employee' | 'admin_only';

async function checkAccess(a: Actor): Promise<void> {
  const settings = ((await getOrganisation(a))?.settings ?? {}) as { glossary_edit?: GlossaryAccess };
  if (settings.glossary_edit === 'admin_only') await requireAdmin(a);
}

// Admin only (updateOrganisation checks and audits it).
export async function setGlossaryAccess(a: Actor, mode: GlossaryAccess): Promise<void> {
  if (mode !== 'any_employee' && mode !== 'admin_only') fail('unknown glossary access');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, glossary_edit: mode } });
}

export async function addEntry(a: Actor, e: NewEntry): Promise<string> {
  await checkAccess(a);
  const id = randomUUID();
  await a.dal.insert('glossary_entries', { id, ...clean(e), origin: 'human', status: 'active', proposed_by: a.profileId, reviewed_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'glossary.added', entity: `glossary:${id}`, after: { term: e.term, meaning: e.meaning } });
  return id;
}

// For agents. Always lands in the review queue, whatever the caller asks for.
export async function proposeEntry(dal: TenantDal, e: NewEntry & { proposedBy: string; source?: string }): Promise<string> {
  if (!e.proposedBy.startsWith('agent:')) fail('only agents propose entries; people add them directly');
  const id = randomUUID();
  await dal.insert('glossary_entries', { id, ...clean(e), origin: 'agent', status: 'proposed', proposed_by: e.proposedBy, source_reference: e.source ?? null });
  await appendAudit(dal, { actor: e.proposedBy, action: 'glossary.proposed', entity: `glossary:${id}`, after: { term: e.term, meaning: e.meaning }, source: e.source });
  return id;
}

export const reviewQueue = (a: Actor) => a.dal.find<Entry>('glossary_entries', { status: 'proposed' });

export async function reviewEntry(a: Actor, id: string, decision: 'approve' | 'reject'): Promise<void> {
  await checkAccess(a);
  const [e] = await a.dal.find<Entry>('glossary_entries', { id });
  if (!e) return fail('no such glossary entry');
  if (e.status !== 'proposed') fail('already reviewed');
  const status = decision === 'approve' ? 'active' : 'rejected';
  // compare-and-set: two reviewers cannot both decide
  if (!(await a.dal.update('glossary_entries', { status, reviewed_by: a.profileId }, { id, status: 'proposed' }))) fail('already reviewed');
  await appendAudit(a.dal, { actor: a.profileId, action: `glossary.${status}`, entity: `glossary:${id}`, before: { status: 'proposed' }, after: { status, term: e.term } });
}

export async function activeGlossary(dal: TenantDal): Promise<{ term: string; meaning: string }[]> {
  return (await dal.find<Entry>('glossary_entries', { status: 'active' })).map(({ term, meaning }) => ({ term, meaning }));
}
