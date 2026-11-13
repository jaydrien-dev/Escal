import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';

export const FLAGS = [
  'accounting', 'e_invoicing', 'hr', 'whatsapp', 'third_party_send', 'idea_to_business_intake', 'machine_portals', 'machine_computer',
] as const;
export type Flag = (typeof FLAGS)[number];

// No row means OFF. Every flag defaults OFF.
export async function isEnabled(dal: TenantDal, flag: Flag): Promise<boolean> {
  const [row] = await dal.find<{ enabled: boolean }>('feature_flags', { flag });
  return row?.enabled ?? false;
}

export async function setFlag(dal: TenantDal, flag: Flag, enabled: boolean, actor: string): Promise<void> {
  if (!FLAGS.includes(flag)) throw new Error(`unknown flag ${flag}`);
  const before = await isEnabled(dal, flag);
  if ((await dal.update('feature_flags', { enabled }, { flag })) === 0) {
    await dal.insert('feature_flags', { flag, enabled });
  }
  await appendAudit(dal, { actor, action: 'flag.set', entity: `flag:${flag}`, before: { enabled: before }, after: { enabled } });
}
