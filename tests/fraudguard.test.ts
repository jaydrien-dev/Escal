import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { alertsFor } from '../agents/loops.ts';
import { guardMail, PAYMENT_CHANGE } from '../chat/fraudguard.ts';
import type { Jev } from '../decisions/jev.ts';
import { ingest } from '../ingestion/ingest.ts';
import { storage } from './fixtures.ts';
import { allowPrivacy, appDb, org } from './helpers.ts';

// The fraud guard: a mail that asks to change where money is paid is flagged for a person, with the facts that matter; Jev decides whether it does; if Jev is
// unsure or down the mail is still flagged, more softly; and a mail that is not about banking costs nothing. The platform never copies an account number anywhere.

const jevSaying = (label: 'change' | 'other' | 'down' | 'unsure', counter?: { n: number }): Jev => allowPrivacy({ threshold: 0.7, client: { async call() {
  if (counter) counter.n++;
  if (label === 'down') throw new Error('offline');
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: label === 'unsure' ? 'change' : label, confidence: label === 'unsure' ? 0.3 : 0.95 } } };
} } });
async function setup() {
  const db = await appDb(); const { actor: a } = await org(db);
  const sup = randomUUID(); await a.dal.insert('counterparties', { id: sup, type: 'supplier', name: 'Supplier Alpha', terms: {}, email: 'accounts@supplier-alpha.example.test' });
  return { a, sup };
}
const newDoc = async (a: Awaited<ReturnType<typeof setup>>['a']) => (await ingest(a, storage(), { filename: 'mail.eml', bytes: Buffer.from('Subject: bank' + String.fromCharCode(10, 10) + randomUUID()) })).id;
const mail = async (a: Awaited<ReturnType<typeof setup>>['a'], over: Partial<Parameters<typeof guardMail>[2]> = {}) => ({ sender: 'accounts@supplier-alpha.example.test', senderName: 'Supplier Alpha', subject: 'Updated bank details', text: 'Our bank account has changed. Pay to account number 88124410 at Harbour Bank from now on.', documentId: await newDoc(a), ...over });

test('a mail that is not about banking costs nothing: Jev is not asked and nothing is raised', async () => {
  const s = await setup(); const counter = { n: 0 };
  expect(await guardMail(s.a.dal, jevSaying('change', counter), await mail(s.a, { subject: 'Delivery on Thursday', text: 'Your order ships on Thursday.' }))).toBe('clear');
  expect(counter.n).toBe(0);
  expect(await alertsFor(s.a)).toHaveLength(0);
});

test('Jev says it is a change: an urgent alert in the decide lane with the facts, from the usual address of a known supplier, and never the account number', async () => {
  const s = await setup();
  const m = await mail(s.a);
  expect(await guardMail(s.a.dal, jevSaying('change'), m)).toBe('flagged');
  const [al] = await alertsFor(s.a);
  expect(al).toMatchObject({ agent: 'admin', loop: 'fraud_guard', lane: 'decide', urgent: true, source: `counterparty:${s.sup}`, link: `/sources/${m.documentId}` });
  expect(al.summary).toBe('Supplier Alpha asks to change payment details: do not pay until you have checked');
  expect(al.reason).toContain('Call them on a phone number you already had, never one from this email.');
  expect(al.reason).toContain("It comes from Supplier Alpha's usual address, but an account can be taken over.");
  expect(al.reason).toContain('It gives an account or IBAN number.');
  expect(`${al.summary} ${al.reason} ${al.draft ?? ''}`).not.toContain('88124410');
  expect(await s.a.dal.find('audit_log', { action: 'fraud.flagged' })).toHaveLength(1);
});

test('the facts: a look-alike name from another address, replies going elsewhere, an IBAN, pressing for speed, and an address nobody knows', async () => {
  const s = await setup();
  await guardMail(s.a.dal, jevSaying('change'), await mail(s.a, { sender: 'accounts@supplier-alpha-billing.example.test', replyTo: 'payments@collect.example.test', subject: 'URGENT bank details', text: 'Supplier Alpha here. Use IBAN GB29NWBK60161331926819 immediately. Do not call.' }));
  const [al] = await alertsFor(s.a);
  expect(al.reason).toContain('The name matches Supplier Alpha, but the address is not the one we have for them.');
  expect(al.reason).toContain('Replies would go to a different address than it came from.');
  expect(al.reason).toContain('It gives an account or IBAN number.');
  expect(al.reason).toContain('It presses for speed or secrecy.');
  expect(al.source).toMatch(/^source_document:/);
  const t = await setup();
  await guardMail(t.a.dal, jevSaying('change'), await mail(t.a, { sender: 'someone@elsewhere.example.test', senderName: 'A. Person' }));
  expect((await alertsFor(t.a))[0].reason).toContain('The address is not one we have on record.');
});

test('Jev says it is not a change: nothing is raised; unsure, down or no Jev: still flagged, softly (not urgent), so nothing is waved through on a guess', async () => {
  const s = await setup();
  expect(await guardMail(s.a.dal, jevSaying('other'), await mail(s.a))).toBe('clear');
  expect(await alertsFor(s.a)).toHaveLength(0);
  for (const [label, jev] of [['unsure', jevSaying('unsure')], ['down', jevSaying('down')], ['none', undefined]] as const) {
    const t = await setup();
    expect(await guardMail(t.a.dal, jev, await mail(t.a)), label).toBe('unchecked');
    const [al] = await alertsFor(t.a);
    expect(al, label).toMatchObject({ urgent: false, lane: 'decide' });
    expect(al.summary, label).toContain('could not be checked automatically');
    expect(al.reason, label).toContain('Read it before paying anything.');
  }
});

test('the same mail raises one alert, however often it is looked at', async () => {
  const s = await setup(); const m = await mail(s.a);
  await guardMail(s.a.dal, jevSaying('change'), m); await guardMail(s.a.dal, jevSaying('change'), m);
  expect(await alertsFor(s.a)).toHaveLength(1);
});

test('the question names what counts, so Jev is asked the same thing the guard acts on', () => {
  expect(PAYMENT_CHANGE.type === 'choice' && Object.keys(PAYMENT_CHANGE.criteria)).toEqual(['change', 'other']);
});
