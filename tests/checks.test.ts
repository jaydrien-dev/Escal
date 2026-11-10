import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { authenticate } from '../accounts/accounts.ts';
import { checkLine, unsupportedFigures, writeChecked } from '../agents/checks.ts';
import type { Writer } from '../agents/writer.ts';
import { messages } from '../chat/chat.ts';
import { createClient } from '../chat/clients.ts';
import { intakeClientMail } from '../chat/intake.ts';
import type { Jev } from '../decisions/jev.ts';
import { usageToday } from '../workflows/usage.ts';
import { addMember, allowPrivacy, appDb, org } from './helpers.ts';

const MATERIAL = 'On record:\n- WIDGET-A price: 3.80 USD per unit [verified]\n- WIDGET-A lead time: 10 working days [verified]\nTheir email:\nHow many days for 1,200 units?';

test('figures in a draft must be in the material; amounts, quantities, percentages and dates are compared as numbers, list numbers are not figures', () => {
  expect(unsupportedFigures('The price is 3.8 USD and the lead time is 10 days for 1200 units.', MATERIAL)).toEqual([]);
  expect(unsupportedFigures('We can do 5 days, and 12% off.', MATERIAL)).toEqual(['5', '12']);
  expect(unsupportedFigures('1. Check the price\n2. Reply to them', MATERIAL)).toEqual([]);
  expect(unsupportedFigures('Delivery by 15 Nov 2026.', 'Dispatch 2026-11-15')).toEqual([]);
  expect(unsupportedFigures('Delivery by 20 Nov.', 'Dispatch 2026-11-15')).toEqual(['20']);
  expect(unsupportedFigures('Call 555-0199', MATERIAL)).toEqual(['555', '0199']);
});

const writerOf = (drafts: string[], checks: string[][] = []): Writer & { writes: string[]; looks: number } => {
  let i = 0, j = 0;
  const w = { model: 'm', promptVersion: 'p', writes: [] as string[], looks: 0,
    async write(instructions: string) { w.writes.push(instructions); return drafts[Math.min(i++, drafts.length - 1)]; },
    async check() { w.looks++; return checks[Math.min(j++, checks.length - 1)] ?? []; } };
  return w;
};

test('a clean draft is shown as it is; a draft with an invented figure is rewritten once; one that is still wrong is shown with a plain list outside the text', async () => {
  const clean = writerOf(['Dear Ann, the lead time is 10 working days.']);
  expect(await writeChecked(clean, 'sys', MATERIAL)).toMatchObject({ text: 'Dear Ann, the lead time is 10 working days.', issues: [], rewritten: false, calls: 2 });
  expect(clean.writes).toHaveLength(1);

  const fixed = writerOf(['Dear Ann, we can do it in 5 days.', 'Dear Ann, we will check the lead time and come back to you.']);
  const got = await writeChecked(fixed, 'sys', MATERIAL);
  expect(got).toMatchObject({ text: 'Dear Ann, we will check the lead time and come back to you.', issues: [], rewritten: true, calls: 4 });
  expect(fixed.writes[1]).toContain('the figure 5 is not in the material'); // the rewrite is told exactly what was wrong

  const stuck = writerOf(['We can do it in 5 days.']);
  const bad = await writeChecked(stuck, 'sys', MATERIAL);
  expect(bad.issues).toEqual(['the figure 5 is not in the material']);
  expect(bad.text).not.toContain('Check before'); // the warning is never part of the text that could be sent
  expect(checkLine(bad.issues)).toBe('Check before you send: the figure 5 is not in the material.');
  expect(checkLine([])).toBe('');
});

test('the model look can flag what numbers cannot (a promise or policy), and a look that fails is ignored, never blocking', async () => {
  const promise = writerOf(['Dear Ann, we guarantee free returns.', 'Dear Ann, we will come back to you.'], [['not supported by the material: "free returns"'], []]);
  expect(await writeChecked(promise, 'sys', MATERIAL)).toMatchObject({ text: 'Dear Ann, we will come back to you.', issues: [], rewritten: true });
  const broken: Writer = { model: 'm', promptVersion: 'p', async write() { return 'Dear Ann, thanks.'; }, async check() { throw new Error('down'); } };
  expect(await writeChecked(broken, 'sys', MATERIAL)).toMatchObject({ text: 'Dear Ann, thanks.', issues: [] });
  const plain: Writer = { model: 'm', promptVersion: 'p', async write() { return 'Dear Ann, thanks.'; } }; // no look offered: still works
  expect(await writeChecked(plain, 'sys', MATERIAL)).toMatchObject({ issues: [], calls: 1 });
});

const jevMail = (needs: string): Jev => allowPrivacy({ threshold: 0.7, client: { async call(_s, qs) {
  const crit = Object.keys((qs.q as { criteria: object }).criteria);
  return { model: 'jev-test-1', answers: { q: { type: 'choice', choice: crit.includes('enquiry') ? needs : 'client', confidence: 0.95 } } };
} } });

test('a mail reply with an invented figure shows the warning beside the draft, not inside it, and its model calls count toward the daily limit', async () => {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const emp = await addMember(db, admin, 'e@x.test', 'employee');
  const employee = await authenticate(db, emp.token);
  const c = await createClient(employee, 'Acme', { email: 'buyer@acme.test' });
  const w = writerOf(['Dear Acme, it will take 3 days.']); // invented on both tries
  await intakeClientMail(admin.dal, jevMail('reply'), { documentId: randomUUID(), own: [], sender: 'buyer@acme.test', senderName: 'Acme', subject: 'Q', text: 'How long does delivery take?' }, { writer: w });
  const card = (await messages(employee, c.threadId)).at(-1)!;
  expect(card.content).toContain('Check before you send: the figure 3 is not in the material.');
  const [ap] = await admin.dal.find<{ proposal: { after: { text: string }; change: string } }>('approvals', { id: card.approval_id! });
  expect(ap.proposal.after.text).toBe('Dear Acme, it will take 3 days.');
  expect(ap.proposal.after.text).not.toContain('Check before'); // the text that "Do it" would send is only the draft
  expect(ap.proposal.change).toContain('Check before you send');
  const [aud] = await admin.dal.find<{ after: { calls: number; unchecked: number } }>('audit_log', { action: 'client.reply_drafted' });
  expect(aud.after).toMatchObject({ calls: 4, unchecked: 1 });
  expect((await usageToday(admin.dal)).calls).toBe(4);
});

import { cleanDraft } from '../agents/checks.ts';
test('what a model adds around an email (a subject line, bold marks, a name placeholder, and notes for the checker after a rule) is cut before anyone sees the draft', () => {
  const raw = '**Subject:** Follow-up on the order\n\nDear Northwind team,\n\n**What we agreed**\n- 800 units at 4.70\n\nBest regards,\n[Your name]\n\n---\n\n**Notes for the checker (not for the email)**\n- I left out the date.';
  expect(cleanDraft(raw)).toBe('Dear Northwind team,\n\nWhat we agreed\n- 800 units at 4.70\n\nBest regards,');
  expect(cleanDraft('Hi Ann,\n\nThanks.\n\nCheers')).toBe('Hi Ann,\n\nThanks.\n\nCheers'); // a clean draft is untouched
  expect(cleanDraft('Hi Ann,\n\nA note: we will check.\n\nCheers')).toBe('Hi Ann,\n\nA note: we will check.\n\nCheers'); // the word note in the middle of a sentence is not a cut
});
