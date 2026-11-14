import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';

// The business's own details for the documents it makes (founder, 13 Nov 2026): its name, its address and anything else printed at the top, and the terms printed at the foot of a
// quote. All of it is free text an admin types once and the platform prints exactly as written: no wording, tax rule, validity period or payment term is ever made up here.
// Quote terms are the place future additions go (validity, payment terms and so on).
export interface Company { name: string; details: string; terms: string }
export async function getCompany(a: Actor): Promise<Company> {
  const s = ((await getOrganisation(a))?.settings ?? {}) as { company?: Partial<Company> };
  return { name: s.company?.name ?? '', details: s.company?.details ?? '', terms: s.company?.terms ?? '' };
}
export async function setCompany(a: Actor, c: Company): Promise<void> {
  await requireAdmin(a);
  const clean = (x: string, max: number) => x.replace(/\r\n/g, '\n').trim().slice(0, max);
  const next = { name: clean(c.name, 120), details: clean(c.details, 1000), terms: clean(c.terms, 2000) };
  if (/<|>/.test(`${next.name}${next.details}${next.terms}`)) throw new AccountError('Use plain text only: no angle brackets.');
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, company: next } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'company.details_set', entity: 'organisation:company', after: { name: next.name, has_details: !!next.details, has_terms: !!next.terms } });
}
