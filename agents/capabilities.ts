// Who can do what (founder, 6 Nov 2026): the six helpers, what each is best at, and the one list to change when a helper learns something new.
export const AGENTS = ['sales', 'admin', 'secretary', 'marketing', 'research', 'accounting'] as const;
export type Agent = (typeof AGENTS)[number];
export const AGENT_NAME: Record<Agent, string> = {
  sales: 'Sales and service agent', admin: 'Admin agent', secretary: 'Secretary agent', marketing: 'Marketing agent', research: 'Research agent', accounting: 'Accounting agent',
};

// One agent in six roles (16 Nov 2026): every role can use every tool and connection; the role says what it is best at. The approval and no-send rules are the platform's, not a role's.
export interface Capability { does: string }
export const CAPABILITIES: Record<Agent, Capability> = {
  sales: {
    does: 'Enquiries, quotes, client messages and replies, deliveries, and the day-to-day order work (order confirmations, order status). Will speak to the outside world through message and phone services when they are connected.',
  },
  marketing: {
    does: 'Anything marketing: briefs, content, campaigns, and looking things up on public sites (social media, pictures) in its own browser. Will use social media and advertising accounts when they are connected.',
  },
  accounting: {
    does: 'Money and deadlines: payments read from the payment service (read only), costs, bills, utilities, subscriptions and taxes, and above all every deadline: what is due, to whom, when, and what was missed. Prepares and reminds; never pays, files or moves money.',
  },
  admin: {
    does: 'Documents, deadlines, filing and reminders, keeping the one filing system (every quote, message, order, document, memory item and job gets one unique code and one place; the person finds it all on the Filing page and can download it), questions from the team about how things work here, and planning the business: prices, margins, options and the business diagram. Recommendations are proposals for a person, never actions.',
  },
  secretary: {
    does: 'Time and people: meeting minutes, decisions and action items from a transcript, follow-ups after a meeting, who is free when, reminders, and the daily brief of what is on today. Reads the calendar that is connected. Never books, sends or promises anything by itself.',
  },
  research: {
    does: 'Looks anything up on the public internet and in other data, with sources. Has a browser for public pages.',
  },
};

export const isAgent = (x: unknown): x is Agent => typeof x === 'string' && (AGENTS as readonly string[]).includes(x);

// Strategy was folded into Admin (founder, 12 Nov 2026). Rows written before then still say 'strategy'; they are kept as they are and read as Admin.
export const LEGACY_AGENT: Record<string, Agent> = { strategy: 'admin' };
export const canonicalAgent = (x: string | null): string | null => (x && LEGACY_AGENT[x]) || x;
