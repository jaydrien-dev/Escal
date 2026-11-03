import { appendAudit } from '../audit/audit.ts';
import { TenantDal, type Queryable } from '../tenancy/dal.ts';

// Internal ops console entry: our staff open a customer's data only through here.
// The access is written to that customer's audit log first, so they can see it. No reason, no access.
// ponytail: `staff` is a plain id; staff sign-in for the console is not built.
export async function openSupportSession(db: Queryable, staff: string, tenantId: string, reason: string): Promise<TenantDal> {
  if (!staff.trim() || !reason.trim()) throw new Error('support access needs a staff id and a reason');
  const dal = new TenantDal(db, tenantId);
  await appendAudit(dal, { actor: `support:${staff}`, action: 'support.access', entity: `tenant:${tenantId}`, after: { reason } });
  return dal;
}
