import type { Actor } from './accounts.ts';

// Spec 9A.5 (changed 6 Nov 2026, lazier): the first thing asked is the work email, because everything else is learned from it.
// Country, languages and thresholds are not asked up front; they are set when first needed.
export const ONBOARDING_STEPS = ['org', 'mailbox', 'invites', 'accepted', 'workflow'] as const;

// Read from our own records. Nothing here changes data; each step is done by the screen that owns it.
// The last step needs an active version, which only an admin's approval can create.
export async function onboardingSteps(a: Actor): Promise<{ step: (typeof ONBOARDING_STEPS)[number]; done: boolean }[]> {
  const done = {
    org: true, // an authenticated admin means the organisation was created
    mailbox: (await a.dal.find('integration_connections', { provider: 'mailbox', status: 'connected' })).length > 0,
    invites: (await a.dal.find('invitations')).length > 0,
    accepted: (await a.dal.find<{ accepted_at: string | null }>('invitations')).some((i) => i.accepted_at),
    workflow: (await a.dal.find<{ active_version_id: string | null }>('workflows')).some((w) => w.active_version_id),
  };
  return ONBOARDING_STEPS.map((step) => ({ step, done: done[step] }));
}
