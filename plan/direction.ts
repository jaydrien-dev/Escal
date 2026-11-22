import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import { chosenStage, currentPlan } from './plan.ts';

// Is this message a change of the DIRECTION of the business? (founder, 17 Nov 2026: changing direction must not be easy.) Jev decides, never the model. When Jev says "change", the Admin is handed a note that tells it to
// slow down: ask what made the person think of it and start the team's evaluation, instead of quietly going along. Unsure or down: no note, and nothing is decided. The hard rule does not depend on this:
// a direction part that is set cannot be changed by one helper anyway (plan/plan.ts), so a miss here is slower, never unsafe.
export const DIRECTION_QUESTION: JevQuestion = {
  type: 'choice', instructions: 'This person has a business plan. Does their message change what the business fundamentally is?',
  criteria: {
    change: 'Yes: it changes who the business is for, the problem it solves, what it sells, how it earns money, or what the business is as a whole. "let us sell to companies instead", "charge a monthly fee instead of per job", "forget that, we should do something else"',
    detail: 'No: it is a detail or something else. A cost, a date, a channel, wording, a next step, a worry, a question, a thank-you, or a request for help or an explanation',
  },
};

export const DIRECTION_NOTE = '\n\n[Note from the platform, not from the person: this message may change the direction of the business. Do not change the plan. First ask, in one short question, what made them think of it and what they have seen. If they still want it, call propose_direction_change: the whole team will judge it from every side and recommend, and they decide. Say plainly that the plan has not changed.]';

export async function directionNote(a: Actor, jev: Jev, text: string): Promise<string> {
  const stage = await chosenStage(a);
  if (!stage || stage === 'ideation' || !(await currentPlan(a))) return ''; // while exploring, the idea may change freely
  const r = await decide(a, jev, 'routing', DIRECTION_QUESTION, { request: text });
  if (!r.ok || r.label !== 'change') return '';
  await appendAudit(a.dal, { actor: 'system', action: 'plan.direction_flagged', entity: `tenant:${a.dal.tenantId}`, after: { read_as: 'change' } });
  return DIRECTION_NOTE;
}
