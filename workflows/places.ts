import type { STEP_TYPES } from '../accounts/accounts.ts';
type StepKind = (typeof STEP_TYPES)[number];

// What workflows may read from and put results into (founder, 7 Nov 2026). Anything not listed here does not exist for a workflow: no web
// search, no phone or text message, no social media. Add a line here when the platform really learns one (and an executor for it).
// A Read step takes mail or files; a Look up step takes the business memory or a public page. A Notify step lands in the team's Inbox;
// a Send step is an email (or WhatsApp once that is switched on), always after approval.
export const INPUT_SOURCES: Partial<Record<StepKind, readonly string[]>> = { extract: ['mailbox', 'uploads'], lookup: ['memory', 'web_page'] };
export const OUTPUT_CHANNELS: Partial<Record<StepKind, readonly string[]>> = { notify: ['inbox'], send: ['email', 'whatsapp'] };
export const WHERE_WORDS: Record<string, string> = {
  mailbox: 'your connected work mail', uploads: 'files you have added', memory: 'what your business already knows', web_page: 'a public web page at an address you allow',
  inbox: "your team's Inbox", email: 'an email, sent only after your approval', whatsapp: 'a WhatsApp message, sent only after your approval',
};
// Some sources need a connection of the same name; the web page one is also what makes the reader run.
const SOURCE_CONNECTOR: Record<string, string> = { mailbox: 'mailbox', web_page: 'web_page' };
export const connectorOf = (s: { connector?: string; source?: string }): string | undefined => s.connector ?? (s.source ? SOURCE_CONNECTOR[s.source] : undefined);
