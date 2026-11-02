import type { TenantDal } from '../tenancy/dal.ts';

export interface AuditEvent {
  actor: string;
  action: string;
  entity: string;
  before?: unknown;
  after?: unknown;
  source?: string;
  model_version?: string;
  prompt_version?: string;
  workflow_version?: string;
}

// Append only. There is deliberately no update or delete function.
export const appendAudit = (dal: TenantDal, e: AuditEvent) =>
  dal.insert('audit_log', { before: null, after: null, ...Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) });

export const listAudit = (dal: TenantDal) => dal.find('audit_log');
