import type { Actor } from '../accounts/accounts.ts';
import { raiseAlert } from '../agents/loops.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Fraud guard (founder, 13 Nov 2026). An email that asks to change where money is paid is the classic scam: it looks like a supplier or a client, and the
// money goes to someone else. The platform never stores or applies bank details, so the guard's whole job is to stop a person paying on the strength of
// such an email without checking. Whether an email does ask for that is a typed decision, so Jev makes it; plain checks add the facts a person needs
// (is the address one we know, does the name match another address, where do replies go, does it press for speed). If Jev is unsure or down the mail is
// still flagged, more softly: the platform never decides a mail is harmless on a guess.
export const PAYMENT_CHANGE: JevQuestion = {
  type: 'choice',
  instructions: 'Does this email ask us to pay a different account than before, or give new bank or payment details to use?',
  criteria: {
    change: 'Asks us to pay somewhere new, or gives new bank or payment details to use from now on, or says the details have changed',
    other: 'Anything else: a normal invoice or statement with the usual details, a receipt, a question about an order or delivery, or a request for our own bank details',
  },
};

// Only mail that talks about banking at all is looked at; the rest costs nothing.
const BANKING = /\b(bank (account|details|transfer)|account (number|details|name)|iban|swift|sort code|routing number|beneficiary|remittance|payment (details|instructions)|wire (transfer)?|change[sd]? (of )?(our |the )?(bank|account|payment))\b/i;
const IBAN = /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/;
const PRESSING = /\b(urgent|urgently|immediately|today only|as soon as possible|asap|do not call|don't call|confidential)\b/i;
const domain = (a: string) => a.split('@')[1]?.toLowerCase() ?? '';

export interface GuardedMail { sender: string | null; senderName?: string | null; replyTo?: string | null; subject?: string | null; text?: string | null; documentId: string }

// Returns what happened: 'flagged' (a person is warned), 'unchecked' (mentions banking but could not be judged; flagged softly), or 'clear' (not about banking, or Jev says it is not a change).
export async function guardMail(dal: TenantDal, jev: Jev | undefined, m: GuardedMail): Promise<'flagged' | 'unchecked' | 'clear'> {
  const text = `${m.subject ?? ''}\n${m.text ?? ''}`;
  if (!BANKING.test(text)) return 'clear';
  const sender = m.sender?.toLowerCase() ?? '';
  const a = { dal, profileId: '00000000-0000-0000-0000-000000000000', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' } as Actor;

  // The facts: plain checks, not decisions.
  const parties = await dal.find<{ id: string; name: string; type: string; email: string | null }>('counterparties');
  const known = parties.find((p) => p.email?.toLowerCase() === sender);
  const lookalike = known ? undefined : parties.find((p) => p.name.length > 3 && new RegExp(`\\b${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(`${m.senderName ?? ''} ${text}`) && p.email && domain(p.email) !== domain(sender));
  const facts: string[] = [];
  if (known) facts.push(`It comes from ${known.name}'s usual address, but an account can be taken over.`);
  else if (lookalike) facts.push(`The name matches ${lookalike.name}, but the address is not the one we have for them.`);
  else facts.push('The address is not one we have on record.');
  if (m.replyTo && domain(m.replyTo) && domain(m.replyTo) !== domain(sender)) facts.push('Replies would go to a different address than it came from.');
  if (IBAN.test(text) || /account\s*(no\.?|number)?\s*[:#]?\s*\d[\d\s-]{7,}/i.test(text)) facts.push('It gives an account or IBAN number.');
  if (PRESSING.test(text)) facts.push('It presses for speed or secrecy.');

  let verdict: 'change' | 'unsure' | 'other' | 'down' = 'down';
  if (jev) {
    const d = await decide(a, jev, 'classification', PAYMENT_CHANGE, { sender, subject: m.subject ?? '', text: (m.text ?? '').trim().slice(0, 1500) });
    verdict = d.ok ? (d.label === 'change' ? 'change' : 'other') : d.unavailable ? 'down' : 'unsure';
  }
  if (verdict === 'other') return 'clear';
  const who = known?.name ?? lookalike?.name ?? m.senderName?.trim() ?? sender ?? 'Someone';
  const sure = verdict === 'change';
  await raiseAlert(dal, { id: 'fraud_guard', agent: 'admin' }, {
    key: `payfraud:${m.documentId}`, lane: 'decide', urgent: sure, link: `/sources/${m.documentId}`,
    source: known ? `counterparty:${known.id}` : `source_document:${m.documentId}`,
    summary: sure ? `${who} asks to change payment details: do not pay until you have checked` : `${who} mentions bank or payment details: this could not be checked automatically`,
    reason: `${sure ? '' : 'Read it before paying anything. '}Call them on a phone number you already had, never one from this email. ${facts.join(' ')}`,
  });
  await appendAudit(dal, { actor: 'agent:admin', action: 'fraud.flagged', entity: `source_document:${m.documentId}`, source: `source_document:${m.documentId}`, after: { verdict, factors: facts.length } });
  return sure ? 'flagged' : 'unchecked';
}
