import type { Actor } from './accounts.ts';

// Spec 9A.5 (changed 6 Nov 2026, lazier): the first thing asked is the work email, because everything else is learned from it.
// Country, languages and thresholds are not asked up front; they are set when first needed.
export const ONBOARDING_STEPS = ['org', 'mailbox', 'invites', 'accepted', 'allowance', 'margin'] as const;

// Read from our own records. Nothing here changes data; each step is done by the screen that owns it.
export async function onboardingSteps(a: Actor): Promise<{ step: (typeof ONBOARDING_STEPS)[number]; done: boolean }[]> {
  const done = {
    org: true, // an authenticated admin means the organisation was created
    mailbox: (await a.dal.find('integration_connections', { provider: 'mailbox', status: 'connected' })).length > 0,
    invites: (await a.dal.find('invitations')).length > 0,
    accepted: (await a.dal.find<{ accepted_at: string | null }>('invitations')).some((i) => i.accepted_at),
    allowance: (await a.dal.find('audit_log', { action: 'allowance.set' })).length > 0, // the owner has answered "what may the team do without asking?" once (founder, 22 Nov 2026)
    margin: typeof ((await a.dal.find<{ settings: { margin_threshold?: number | null } | null }>('organisations'))[0]?.settings?.margin_threshold) === 'number', // the minimum margin a quote must keep
  };
  return ONBOARDING_STEPS.map((step) => ({ step, done: done[step] }));
}
