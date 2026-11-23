import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

export const FLAGS = [
  'accounting', 'e_invoicing', 'hr', 'whatsapp', 'third_party_send', 'idea_to_business_intake', 'machine_portals', 'machine_computer', 'autopilot', 'compliance',
] as const;
export type Flag = (typeof FLAGS)[number];

// No row means the flag's default: OFF for every flag, except the two for the helpers' own machines, which are ON while the founder tests (15 Nov 2026: a helper that cannot open a browser
// because a switch nobody knew about was off is worse than no switch). An admin can still switch them off, and that choice is kept.
const DEFAULT_ON: readonly Flag[] = ['machine_portals', 'machine_computer', 'autopilot', 'compliance']; // compliance ON by default (23 Nov 2026, delegated by the founder): errands and law notes only read public pages and record steps for a person; a business started from My business needs them without finding a switch // autopilot ON (founder, 18 Nov 2026): it still does nothing until sending is on and a kind has earned trust
export async function isEnabled(dal: TenantDal, flag: Flag): Promise<boolean> {
  const [row] = await dal.find<{ enabled: boolean }>('feature_flags', { flag });
  return row?.enabled ?? DEFAULT_ON.includes(flag);
}

export async function setFlag(dal: TenantDal, flag: Flag, enabled: boolean, actor: string): Promise<void> {
  if (!FLAGS.includes(flag)) throw new Error(`unknown flag ${flag}`);
  const before = await isEnabled(dal, flag);
  if ((await dal.update('feature_flags', { enabled }, { flag })) === 0) {
    await dal.insert('feature_flags', { flag, enabled });
  }
  await appendAudit(dal, { actor, action: 'flag.set', entity: `flag:${flag}`, before: { enabled: before }, after: { enabled } });
}
