import type { STEP_TYPES } from '../accounts/accounts.ts';

// Who can do what (founder, 6 Nov 2026). Every step of a workflow is handled by at least one helper, or several working together, and
// the Builder coordinates them all. A step is only drawn up if it is within what the platform can really do: either a helper does it by
// itself, or a helper prepares it and a person finishes it (assisted), or a person does it with a helper keeping track (manual).
// This file holds no logic about the world outside; it is the one list to change when a helper learns something new (a social media
// account, an advertising account, a phone or message service, a browser).
export const AGENTS = ['builder', 'sales', 'admin', 'secretary', 'marketing', 'research'] as const;
export type Agent = (typeof AGENTS)[number];
export const AGENT_NAME: Record<Agent, string> = {
  builder: 'Builder agent', sales: 'Sales and service agent', admin: 'Admin agent', secretary: 'Secretary agent', marketing: 'Marketing agent', research: 'Research agent',
};

type StepKind = (typeof STEP_TYPES)[number];
export interface Capability { does: string; steps: readonly StepKind[]; connectors: readonly string[] }

export const CAPABILITIES: Record<Agent, Capability> = {
  builder: {
    does: 'Builds and runs workflows, coordinates the other helpers, and does the day-to-day work (orders, order status). Has a browser for public pages, and can use a portal (a site the business logs in to, with no API) through a temporary cloud computer, read-only. Can take on any kind of step.',
    steps: ['extract', 'lookup', 'compare', 'compute', 'draft', 'route', 'request_approval', 'send', 'update_record', 'notify', 'log', 'decision', 'wait', 'repeat', 'subprocess', 'end', 'note'], connectors: ['*'],
  },
  sales: {
    does: 'Enquiries, quotes, client messages and replies, deliveries. Will speak to the outside world through message and phone services when they are connected.',
    steps: ['extract', 'lookup', 'compare', 'compute', 'draft', 'route', 'notify', 'send', 'decision', 'wait', 'repeat', 'end', 'note'], connectors: ['mailbox', 'email', 'portal'],
  },
  marketing: {
    does: 'Anything marketing: briefs, content, campaigns. Will use social media and advertising accounts when they are connected.',
    steps: ['lookup', 'compare', 'compute', 'draft', 'notify'], connectors: ['google_drive'],
  },
  admin: {
    does: 'Documents, deadlines, filing and reminders, keeping the one filing system (every quote, message, order, document, memory item and job gets one unique code and one place; the person finds it all on the Filing page and can download it), questions from the team about how things work here, and planning the business: prices, margins, options and the business diagram. Recommendations are proposals for a person, never actions.',
    steps: ['extract', 'lookup', 'compare', 'compute', 'draft', 'update_record', 'notify', 'log', 'decision', 'wait', 'repeat', 'end', 'note'], connectors: ['google_drive', 'mailbox', 'email', 'portal'],
  },
  secretary: {
    does: 'Time and people: meeting minutes, decisions and action items from a transcript, follow-ups after a meeting, who is free when, reminders, and the daily brief of what is on today. Reads the calendar that is connected. Never books, sends or promises anything by itself.',
    steps: ['extract', 'lookup', 'compare', 'compute', 'draft', 'notify', 'log', 'decision', 'wait', 'repeat', 'end', 'note'], connectors: ['google_workspace', 'microsoft_365', 'mailbox', 'email'],
  },
  research: {
    does: 'Looks anything up on the public internet and in other data, with sources. Has a browser for public pages.',
    steps: ['extract', 'lookup', 'compare', 'compute', 'draft'], connectors: ['web_page'],
  },
};

// The kinds of step the platform runs by itself today (an executor exists). Everything else is finished by a person with a helper's help.
export const PLATFORM_DOES: readonly StepKind[] = ['extract', 'lookup', 'compare', 'compute', 'draft', 'request_approval', 'log', 'decision', 'wait', 'repeat', 'subprocess', 'end', 'note'];

export const isAgent = (x: unknown): x is Agent => typeof x === 'string' && (AGENTS as readonly string[]).includes(x);

// The helpers that could take this step: they handle its kind of step and, if it uses a connection, that one.
export function agentsFor(step: { type: StepKind; connector?: string }): Agent[] {
  return AGENTS.filter((a) => CAPABILITIES[a].steps.includes(step.type) && (!step.connector || CAPABILITIES[a].connectors.includes('*') || CAPABILITIES[a].connectors.includes(step.connector)));
}

// Strategy was folded into Admin (founder, 12 Nov 2026). Rows written before then still say 'strategy'; they are kept as they are and read as Admin.
export const LEGACY_AGENT: Record<string, Agent> = { strategy: 'admin' };
export const canonicalAgent = (x: string | null): string | null => (x && LEGACY_AGENT[x]) || x;
