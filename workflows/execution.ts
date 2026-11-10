import type { Actor } from '../accounts/accounts.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import { agentsFor, AGENT_NAME, CAPABILITIES, isAgent, PLATFORM_DOES, type Agent } from '../agents/capabilities.ts';
import type { Definition, Step } from './definition.ts';
import { connectorOf } from './places.ts';

// Who does each step (founder, 6 Nov 2026): a step that needs a login, moves money or touches very high-risk confidential data is never
// automatic. Jev decides (a typed classification); whatever the drafting model claimed is ignored. If Jev is unsure or unavailable the
// step is assisted: prepared by the platform, finished by a person. The platform's own steps (a record, an approval, a note to the
// team) are automatic by nature and are not asked about.
export const EXECUTION_QUESTION: JevQuestion = {
  type: 'choice', instructions: 'Can the platform do this step by itself, or must a person do it?',
  criteria: {
    automatic_ok: 'The platform can do this by itself: reading, looking something up, working something out, or drafting for someone to review',
    needs_login: 'Someone has to sign in to a website or an account to do this',
    high_risk: 'This moves money, or touches bank details, identity numbers or other very high-risk confidential information',
    needs_person: 'Only a person can do this: a phone call, a visit, handing something over, or anything physical that no helper has the means for',
  },
};
const OWN: Step['type'][] = ['log', 'request_approval', 'notify', 'decision', 'wait', 'repeat', 'subprocess', 'end', 'note']; // the platform's own steps are automatic by nature
const PROOF: Record<string, string[]> = { send: ['reply_email'], draft: ['reply_email'], update_record: ['record_change'] };

export async function applyExecution(a: Actor, jev: Jev, def: Definition): Promise<Definition> {
  const steps: Step[] = [];
  const signIn = new Set((await a.dal.find<{ host: string }>('web_sites', { needs_person: true })).map((x) => x.host)); // a page reader site that asked for a sign-in
  for (const s of def.steps) {
    if (s.execution === 'manual' || s.execution === 'assisted') { steps.push(fill(s, s.execution, false)); continue; }
    if (connectorOf(s) === 'web_page' && signIn.has(String((s.params as { site?: string } | undefined)?.site))) { steps.push(fill(s, 'assisted', false)); continue; }
    if (OWN.includes(s.type)) { steps.push({ ...s, execution: 'automatic' }); continue; }
    const d = await decide(a, jev, 'classification', EXECUTION_QUESTION, { step: s.label, type: s.type, connector: s.connector ?? null }, { type: s.type });
    // Automatic only if Jev says it is within the helpers' means AND the platform really runs that kind of step today; otherwise a person finishes it.
    if (d.ok && d.label === 'automatic_ok' && PLATFORM_DOES.includes(s.type)) steps.push({ ...s, execution: 'automatic' });
    else if (d.ok && d.label === 'needs_person') steps.push(fill(s, 'manual', false));
    else steps.push(fill(s, 'assisted', d.ok && d.label === 'high_risk'));
  }
  return { ...def, steps };
}

// Defaults for a step a person does: employees do it, within a day, and say how it is proved. High-risk ones are an admin's.
function fill(s: Step, execution: 'assisted' | 'manual', admin: boolean): Step {
  return { ...s, execution, owner: s.owner ?? (admin ? 'admin' : 'employee'), due_in_hours: s.due_in_hours ?? 24, evidence: s.evidence?.length ? s.evidence : execution === 'manual' ? ['confirmation_text'] : (PROOF[s.type] ?? ['confirmation_text']) };
}

// Every step gets the helper or helpers that handle it. The Builder drafting may suggest helpers; only ones that can do that kind of step are kept.
// If a step could go to several helpers and none was suggested, Jev chooses (a routing decision, so never the model). If Jev cannot choose, the
// Builder, who can take any step and coordinates all of them, leads. Without Jev the Builder leads every step.
export async function assignAgents(a: Actor, jev: Jev | undefined, def: Definition): Promise<Definition> {
  const steps: Step[] = [];
  for (const s of def.steps) {
    const can = agentsFor({ type: s.type, connector: connectorOf(s) });
    const named = (s.agents ?? []).filter((x): x is Agent => isAgent(x) && can.includes(x));
    if (named.length) { steps.push({ ...s, agents: named.slice(0, 3) }); continue; }
    let lead: Agent = 'builder';
    if (can.length === 1) lead = can[0];
    else if (jev && can.length > 1) {
      const q: JevQuestion = { type: 'choice', instructions: 'Which helper should handle this step?', criteria: Object.fromEntries(can.map((x) => [x, CAPABILITIES[x].does])) };
      const d = await decide(a, jev, 'routing', q, { step: s.label, type: s.type }, { type: s.type });
      if (d.ok && isAgent(d.label)) lead = d.label;
    }
    steps.push({ ...s, agents: lead === 'builder' ? ['builder'] : [lead] });
  }
  return { ...def, steps };
}

export const helperNames = (agents: Agent[] | undefined) => (agents ?? []).map((x) => AGENT_NAME[x]).join(' and ');
