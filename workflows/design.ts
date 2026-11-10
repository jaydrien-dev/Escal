import { requireAdmin, type Actor } from '../accounts/accounts.ts';
import { buildWorkflow, type BuildResult, type Drafter } from './builder.ts';
import { appendAudit } from '../audit/audit.ts';
import type { Jev } from '../decisions/jev.ts';
import { AUTO_DRAFT_AFTER_MESSAGES, AUTO_DRAFT_RETRY_HOURS } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import { buildDigest, type Digest } from './evidence.ts';

// Drafting from evidence (Session 13C). There is no single "main workflow" any more (founder, 8 Nov 2026): a business has many
// rules, each a workflow, and a draft is never live until someone approves turning it on, exactly like any other workflow.

// The agents' own workflows are named "<agent> agent"; they are the agents, not rules the business drew.
export const isAgentWorkflow = (name: string) => / agent$/i.test(name);

// A first draft from what the business already does, not from an interview. It starts a new workflow.
export async function draftFromEvidence(a: Actor, drafter: Drafter, digest: Digest): Promise<BuildResult> {
  await requireAdmin(a);
  return buildWorkflow(a, drafter, { request: 'Draft the workflow from the evidence. Use only what it shows.', digest }, true);
}

// Nobody asks for the first draft (the laziness rule). Once enough mail has been read, and no workflow of the business is live and the
// Builder has not already done this, the Builder drafts one from the evidence by itself. It is only a draft: it goes live through the usual approval, and the admin's
// first sight of it is one page in the Inbox with every step ready to accept. A try that did not come out is repeated no sooner than a day later.
export async function autoDraft(dal: TenantDal, drafter: Drafter, now = new Date(), jev?: Jev): Promise<boolean> {
  if ((await dal.find<{ name: string; active_version_id: string | null }>('workflows')).some((w) => w.active_version_id && !isAgentWorkflow(w.name))) return false;
  const [org] = await dal.find<{ id: string; settings: Record<string, unknown> | null }>('organisations');
  if ((await dal.find<{ action: string; after: { result?: string } | null }>('audit_log')).some((e) => e.action === 'workflow.auto_drafted' && e.after?.result === 'drafted')) return false; // once only
  const tried = org?.settings?.auto_draft_at as string | undefined;
  if (tried && now.getTime() - new Date(tried).getTime() < AUTO_DRAFT_RETRY_HOURS * 3_600_000) return false;
  const digest = await buildDigest(dal);
  if (digest.messages + digest.uploads < AUTO_DRAFT_AFTER_MESSAGES) return false; // mail and what people upload both count
  if (org) await dal.update('organisations', { settings: { ...(org.settings ?? {}), auto_draft_at: now.toISOString() } }, { id: org.id });
  const proposer = { dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' } as Actor;
  const r = await buildWorkflow(proposer, drafter, { request: 'Draft the workflow from the evidence. Use only what it shows.', digest, jev }, true);
  await appendAudit(dal, { actor: 'system:builder', action: 'workflow.auto_drafted', entity: 'workflow:new', after: { result: r.status } });
  return r.status === 'drafted';
}
