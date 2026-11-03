import { getOrganisation } from './organisation.ts';
import type { Actor } from './accounts.ts';

export const ONBOARDING_STEPS = ['org', 'settings', 'invites', 'accepted', 'workflow'] as const;

// Spec 9A.5, read from our own records. Nothing here changes data; each step is done by the screen that owns it.
// Step 5 (first workflow on) needs an active version, which only an admin's approval can create.
export async function onboardingSteps(a: Actor): Promise<{ step: (typeof ONBOARDING_STEPS)[number]; done: boolean }[]> {
  const org = await getOrganisation(a);
  const s = (org?.settings ?? {}) as { margin_threshold?: number | null };
  const done = {
    org: true, // an authenticated admin means the organisation was created
    // Margin has no default (founder), so "set" means an admin chose a value.
    settings: !!org?.country && ((org.languages as string[])?.length ?? 0) > 0
      && Object.keys((org.approval_rules as object) ?? {}).length > 0 && s.margin_threshold != null,
    invites: (await a.dal.find('invitations')).length > 0,
    accepted: (await a.dal.find<{ accepted_at: string | null }>('invitations')).some((i) => i.accepted_at),
    workflow: (await a.dal.find<{ active_version_id: string | null }>('workflows')).some((w) => w.active_version_id),
  };
  return ONBOARDING_STEPS.map((step) => ({ step, done: done[step] }));
}
