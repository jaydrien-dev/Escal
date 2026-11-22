import { appendAudit } from '../audit/audit.ts';
import { AccountError, requireAdmin, suspend, type Actor } from './accounts.ts';

// Handing a business to another owner (Session 29). The new owner must already be an active admin here (made one with the usual offer and
// their own acceptance, so nobody is made owner without saying yes). The current admin is then suspended and signed out everywhere: no access
// is kept. The last-admin rule holds because the new owner is an active admin first. Other admins are the new owner's to keep or suspend.
export async function handOver(a: Actor, toProfileId: string): Promise<void> {
  await requireAdmin(a);
  if (toProfileId === a.profileId) throw new AccountError('Pick the person who takes over.');
  const [m] = await a.dal.find<{ role: string }>('memberships', { profile_id: toProfileId });
  const [p] = await a.dal.find<{ status: string }>('profiles', { id: toProfileId });
  if (m?.role !== 'admin' || p?.status !== 'active') throw new AccountError('The new owner must already be an active admin of this business. Make them an admin first.');
  await suspend(a, a.profileId);
  await a.dal.update('sessions', { revoked: true }, { profile_id: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'business.handed_over', entity: `profile:${toProfileId}`, after: { from: a.profileId } });
}
