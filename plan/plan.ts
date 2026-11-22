import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { emit, NONE } from '../agents/core.ts';
import { appendAudit } from '../audit/audit.ts';
import { getApproval, onApproved, type ApprovalRow } from '../approvals/approvals.ts';
import { MIN_OWNER_FACTS } from '../config/asks.ts';

// "My business" (founder, 17 Nov 2026): one clear, always current overview of the business, kept by the Admin helper from everything the person has said. Every change is a new version (agent_outputs
// are append-only, so nothing is overwritten); every section keeps the words or records it rests on. A change of DIRECTION (who it is for, the problem, what is sold, how it earns, the summary) is never made
// by one helper: the whole team judges it from its own side and a person says "Do it" (propose_direction_change, agents/plan-tools.ts). Wording and details change freely, with a source.
export const SECTIONS = {
  summary: { label: 'The business in a few lines', direction: true },
  customers: { label: 'Who it is for', direction: true },
  problem: { label: 'The problem it solves', direction: true },
  offer: { label: 'What it sells', direction: true },
  earns: { label: 'How it earns', direction: true },
  reach: { label: 'How customers find it', direction: false },
  owner: { label: 'The owner: skills, time and money to start', direction: false },
  money: { label: 'Costs, prices and what it needs to start', direction: false },
  risks: { label: 'Risks and what is not known yet', direction: false },
  next: { label: 'Next steps', direction: false },
  notes: { label: 'Notes', direction: false },
  diagram: { label: 'Diagram', direction: false }, // the code of a diagram made earlier (ART-...)
} as const;
export type SectionKey = keyof typeof SECTIONS;
export const SECTION_KEYS = Object.keys(SECTIONS) as SectionKey[];
export const isSection = (k: string): k is SectionKey => k in SECTIONS;

export interface Part { text: string; sources: string[]; at: string; by: string }
export interface Plan { v: number; sections: Partial<Record<SectionKey, Part>>; changed: SectionKey | null; why: string | null }

export const STAGES = ['ideation', 'plan', 'running'] as const;
export type Stage = (typeof STAGES)[number];
// A business that never chose is treated as one with a plan: the careful behaviour is the default. Only "ideation" lets the direction sections change without a team evaluation.
export async function stageOf(a: Actor): Promise<Stage> {
  const s = ((await getOrganisation(a))?.settings ?? {}) as { business_stage?: Stage };
  return s.business_stage && (STAGES as readonly string[]).includes(s.business_stage) ? s.business_stage : 'plan';
}
// The stage a person chose on purpose, or null for a business that never chose (it keeps its ordinary helpers; only a business started here gets the guided ones).
export async function chosenStage(a: Actor): Promise<Stage | null> {
  const s = ((await getOrganisation(a))?.settings ?? {}) as { business_stage?: Stage };
  return s.business_stage && (STAGES as readonly string[]).includes(s.business_stage) ? s.business_stage : null;
}
export async function setStage(a: Actor, to: Stage): Promise<void> {
  const settings = ((await getOrganisation(a))?.settings ?? {}) as Record<string, unknown>;
  await updateOrganisation(a, { settings: { ...settings, business_stage: to } });
  await appendAudit(a.dal, { actor: a.profileId, action: 'business.stage', entity: `tenant:${a.dal.tenantId}`, before: { stage: settings.business_stage ?? null }, after: { stage: to } });
}

export async function planVersions(a: Actor): Promise<Plan[]> {
  const rows = await a.dal.find<{ content: Plan }>('agent_outputs', { kind: 'plan_version' });
  return rows.map((r) => r.content).sort((x, y) => x.v - y.v);
}
export const currentPlan = async (a: Actor): Promise<Plan | null> => (await planVersions(a)).at(-1) ?? null;

export type Saved = { ok: true; v: number } | { ok: false; reason: string; needsTeam?: boolean };

// Writes one section as a new version. `by` is who stands behind it ("agent:admin", or the person who said Do it).
export async function saveSection(a: Actor, o: { key: string; text: string; sources: string[]; by: string; why?: string; viaTeam?: boolean }): Promise<Saved> {
  if (!isSection(o.key)) return { ok: false, reason: `"${o.key}" is not a part of the plan. Use one of: ${SECTION_KEYS.join(', ')}.` };
  const text = o.text.trim();
  if (text.length < 10 || text.length > 4000) return { ok: false, reason: 'A section needs between 10 and 4000 characters of real content.' };
  if (!o.sources.length) return { ok: false, reason: 'A section must rest on something: quote what the person said, or cite a record you read.' };
  const cur = await currentPlan(a), old = cur?.sections[o.key];
  if (old?.text === text) return { ok: false, reason: 'That is already what the plan says.' };
  if (SECTIONS[o.key].direction && old && !o.viaTeam && (await stageOf(a)) !== 'ideation') {
    return { ok: false, needsTeam: true, reason: `"${SECTIONS[o.key].label}" is the direction of the business and already set. A change of direction is never made by one helper: the whole team judges it, then a person decides. Use propose_direction_change.` };
  }
  // "Surprise me" is the mistake of most idea tools: while exploring, no idea (a direction part) is written until the person's own words say enough about them.
  if (SECTIONS[o.key].direction && (await stageOf(a)) === 'ideation') {
    const known = new Set((cur?.sections.owner?.sources ?? []).filter((s) => s.startsWith('chat_message:'))).size;
    if (known < MIN_OWNER_FACTS) return { ok: false, reason: `Not yet. Before any idea goes into the plan, learn more about the person: so far ${known} thing(s) they said are on record in the "owner" part, and at least ${MIN_OWNER_FACTS} are needed (what they are good at, problems they have met, their time and money, where they live, who they know, why they want this). Ask them, one question at a time.` };
  }
  // What a person has told us about themselves, and notes, accumulate: each update keeps the earlier sources.
  const sources = o.key === 'owner' || o.key === 'notes' ? [...new Set([...(old?.sources ?? []), ...o.sources])] : o.sources;
  const v = (cur?.v ?? 0) + 1, at = new Date().toISOString();
  const plan: Plan = { v, sections: { ...cur?.sections, [o.key]: { text, sources, at, by: o.by } }, changed: o.key, why: o.why?.slice(0, 300) ?? null };
  await emit(a, 'admin', { kind: 'plan_version', v: NONE, content: plan });
  await appendAudit(a.dal, { actor: o.by, action: 'plan.changed', entity: `plan:v${v}`, before: { section: o.key, text: old?.text ?? null }, after: { section: o.key, text }, source: o.sources[0] });
  return { ok: true, v };
}

// What happens when a person says "Do it" to a proposed change of direction.
export const DIRECTION_STEP = 'direction_change';
onApproved(DIRECTION_STEP, async (a: Actor, decided: ApprovalRow) => {
  const ap = await getApproval(a.dal, decided.id); // the card as it is now: a person's edit is on it
  const [p] = await a.dal.find<{ content: { key: string; text: string; sources: string[]; why: string } }>('agent_outputs', { approval_id: ap.id });
  if (!p) throw new AccountError('the proposal could not be found');
  const said = (ap.edited_after as { text?: unknown } | null)?.text, text = typeof said === 'string' && said.trim() ? said : p.content.text; // an edit arrives as the card's fields
  try {
    const r = await saveSection(a, { key: p.content.key, text, sources: [...p.content.sources, `approval:${ap.id}`], by: ap.decided_by ?? a.profileId, why: p.content.why, viaTeam: true });
    if (!r.ok) await appendAudit(a.dal, { actor: 'system', action: 'plan.change_not_applied', entity: `approval:${ap.id}`, after: { reason: r.reason } });
  } catch (e) { await appendAudit(a.dal, { actor: 'system', action: 'plan.change_not_applied', entity: `approval:${ap.id}`, after: { reason: e instanceof Error ? e.message : 'failed' } }); }
});

// A person starts: either exploring (the Admin leads) or with an idea already (straight to the plan). The Admin speaks first, in fixed words, so nobody faces an empty box.
export const OPENING = {
  ideation: 'Hello, I am your Admin helper. I will help you find a business that suits you, and I will do most of the asking: one question at a time, and nothing is decided without you. I will not hand you a made-up idea, and I cannot promise any business will earn money. To start: what kind of work have you done, or what are you good at?',
  plan: 'Hello, I am your Admin helper. Tell me about your idea in your own words: what is it, and who is it for? I will ask the rest one question at a time and write it up on the My business page as we go. I cannot promise any business will earn money, but I can help you see clearly what it needs.',
} as const;
export async function beginBusiness(a: Actor, mode: 'ideation' | 'plan'): Promise<string> {
  if (!(mode in OPENING)) throw new AccountError('Choose how to start.');
  if (await currentPlan(a)) throw new AccountError('This business already has a plan.');
  await setStage(a, mode);
  // The chat is made here, not through chat/chat.ts, which would make this file and the helpers import each other.
  const id = randomUUID();
  await a.dal.insert('chat_threads', { id, title: mode === 'ideation' ? 'Finding my business idea' : 'My business plan', agent: 'admin', created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: 'chat.thread_created', entity: `chat_thread:${id}`, after: { agent: 'admin' } });
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: OPENING[mode], agent: 'admin', thread_id: id });
  return id;
}

// "This is my idea": the person moves from exploring to planning. From now on the main parts change only after the whole team has judged the change.
// The person starts running the business: from the plan stage only, by an admin, audited (setStage). Nothing else changes; the helpers already work from the plan.
export async function startRunning(a: Actor): Promise<void> {
  if ((await stageOf(a)) !== 'plan') throw new AccountError('The business can start running once it has a plan.');
  if (!(await currentPlan(a))) throw new AccountError('There is no plan yet. Tell your Admin helper in Chat.');
  await setStage(a, 'running');
}
export async function ideaChosen(a: Actor): Promise<void> {
  if ((await stageOf(a)) !== 'ideation') throw new AccountError('The plan is already past the idea stage.');
  const p = await currentPlan(a), missing = (['summary', 'customers', 'problem', 'offer'] as const).filter((k) => !p?.sections[k]);
  if (missing.length) throw new AccountError(`The idea is not written down yet: ${missing.map((k) => SECTIONS[k].label.toLowerCase()).join(', ')}. Tell your Admin helper in Chat.`);
  await setStage(a, 'plan');
}
