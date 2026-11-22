import { randomUUID } from 'node:crypto';
import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { getOrganisation, updateOrganisation } from '../accounts/organisation.ts';
import { appendAudit } from '../audit/audit.ts';
import { FLAGS, isEnabled, setFlag, type Flag } from '../config/flags.ts';

// A seed (Session 20, founder 17 Nov 2026): a business as a file the owner carries. It holds STRUCTURE (how the business is set up) and
// LESSONS (what was tried, what came of it), never a client, price, document, memory or any other row. Nothing crosses tenants inside the
// system: an admin downloads the file and another business's admin loads it, so "same owner" holds because a person carries it. Passing
// lessons to different customers waits for the opt-in in Stage C.
const fail = (m: string): never => { throw new AccountError(m); };
const SETTINGS_KEYS = ['mandate', 'stages', 'workers', 'daily_model_calls', 'loops'] as const; // 'loops' = which standing checks are on or off (Session 30); // not paused_all, exchange rates or the plan: those are this business's own
// third_party_send is left out on purpose: sending out is each new owner's own yes.
const SEED_FLAGS: readonly Flag[] = FLAGS.filter((f) => ['autopilot', 'accounting', 'compliance'].includes(f));
const GOAL_KINDS = ['reply_within_days', 'quote_within_days', 'min_margin', 'collect_within_days'];

export interface Lesson { tried: string; result: 'worked' | 'failed'; advice: 'repeat' | 'avoid' }
export interface Seed {
  version: 1; made_on: string;
  structure: { settings: Record<string, unknown>; approval_rules: unknown; languages: unknown; flags: Record<string, boolean>; goals: { kind: string; target: number }[] };
  lessons: Lesson[];
}

/** Why this text cannot be a lesson, or null. A lesson says what kind of thing, never who or how much: no number, address, link or name. */
export function lessonProblem(text: string, names: string[] = []): string | null {
  const t = text.trim();
  if (t.length < 8 || t.length > 300) return 'A lesson is one short sentence, 8 to 300 characters.';
  if (/[0-9]/.test(t)) return 'A lesson carries no figure or date. Say it in general words.';
  if (/[@$€£¥]|https?:|www\./i.test(t)) return 'A lesson carries no address, link or money sign.';
  // a capital letter inside a sentence is a name (the first word of each sentence is allowed)
  if (t.split(/[.!?]\s+/).some((s) => /\s[A-Z]/.test(s.trim()))) return 'A lesson carries no names. Say "a client" or "a supplier".';
  const plain = (s: string) => ` ${s.toLowerCase().replace(/[^a-z]+/g, ' ').trim()} `; // whole words only: "Org" must not block "organise"
  const hit = names.map(plain).find((n) => n.length > 3 && plain(t).includes(n));
  return hit ? 'That is a name from this business. Say "a client" or "a supplier".' : null;
}

/** Every name this business holds that a lesson must not repeat: the business, its clients and suppliers. */
async function namesHere(a: Actor): Promise<string[]> {
  const people = await a.dal.find<{ name: string }>('counterparties');
  return [...people.map((p) => p.name), (await getOrganisation(a) as { name?: string } | undefined)?.name ?? ''].filter(Boolean);
}

export async function addLesson(a: Actor, l: Lesson, origin: 'own' | 'seed' = 'own'): Promise<void> {
  await requireAdmin(a);
  if (!['worked', 'failed'].includes(l.result) || !['repeat', 'avoid'].includes(l.advice)) fail('A lesson says whether it worked or failed, and whether to repeat or avoid it.');
  const bad = lessonProblem(l.tried, await namesHere(a));
  if (bad) fail(bad);
  const id = randomUUID();
  await a.dal.insert('lessons', { id, tried: l.tried.trim(), result: l.result, advice: l.advice, origin, created_by: a.profileId });
  await appendAudit(a.dal, { actor: a.profileId, action: origin === 'seed' ? 'lesson.from_seed' : 'lesson.added', entity: `lesson:${id}` });
}

/** The seed of this business: structure and the lessons it wrote itself (ones carried in from another seed go along too). */
export async function makeSeed(a: Actor, now = new Date()): Promise<{ filename: string; json: string }> {
  await requireAdmin(a);
  const org = (await getOrganisation(a)) as { settings?: Record<string, unknown>; approval_rules?: unknown; languages?: unknown } | undefined;
  const names = await namesHere(a);
  const flags: Record<string, boolean> = {};
  for (const f of SEED_FLAGS) flags[f] = await isEnabled(a.dal, f);
  const goals = (await a.dal.find<{ kind: string; target: string | number; active: boolean }>('goals')).filter((g) => g.active).map((g) => ({ kind: g.kind, target: Number(g.target) }));
  // lessons are checked again on the way out: a wording that now matches a name added later stays home
  const lessons = (await a.dal.find<Lesson>('lessons')).filter((l) => !lessonProblem(l.tried, names)).map((l) => ({ tried: l.tried, result: l.result, advice: l.advice }));
  const seed: Seed = {
    version: 1, made_on: now.toISOString().slice(0, 10),
    structure: { settings: Object.fromEntries(SETTINGS_KEYS.filter((k) => org?.settings?.[k] !== undefined).map((k) => [k, org!.settings![k]])), approval_rules: org?.approval_rules ?? {}, languages: org?.languages ?? ['en'], flags, goals },
    lessons,
  };
  await appendAudit(a.dal, { actor: a.profileId, action: 'seed.made', entity: `tenant:${a.dal.tenantId}`, after: { lessons: lessons.length, goals: goals.length } });
  return { filename: `seed-${seed.made_on}.json`, json: JSON.stringify(seed, null, 2) };
}

/** Starts this business from a seed file. Only known fields are read, anything else is ignored; lessons that fail the check are skipped and counted. */
export async function applySeed(a: Actor, raw: string): Promise<{ lessons: number; skipped: number }> {
  await requireAdmin(a);
  let s: Seed;
  try { s = JSON.parse(raw) as Seed; } catch { return fail('That is not a seed file.'); }
  if (s?.version !== 1 || !s.structure || !Array.isArray(s.lessons)) fail('That is not a seed file.');
  const org = (await getOrganisation(a)) as { settings?: Record<string, unknown> } | undefined;
  const settings = { ...(org?.settings ?? {}) };
  for (const k of SETTINGS_KEYS) if (s.structure.settings?.[k] !== undefined && k !== 'loops') settings[k] = s.structure.settings[k];
  // The standing checks a seed switches on or off: only checks this platform has, only true or false; anything else in the file is ignored.
  (await import('../agents/standing.ts')).registerStandingLoops(); // idempotent: a map keyed by id
  const known = new Set((await import('../agents/loops.ts')).registeredLoops().map((l) => l.id)), sw = s.structure.settings?.loops as Record<string, unknown> | undefined;
  if (sw && typeof sw === 'object') settings.loops = { ...((settings.loops as Record<string, boolean> | undefined) ?? {}), ...Object.fromEntries(Object.entries(sw).filter(([id, v]) => known.has(id) && typeof v === 'boolean')) };
  await updateOrganisation(a, { settings, approval_rules: s.structure.approval_rules ?? {}, ...(Array.isArray(s.structure.languages) ? { languages: s.structure.languages } : {}) });
  for (const f of SEED_FLAGS) if (typeof s.structure.flags?.[f] === 'boolean') await setFlag(a.dal, f, s.structure.flags[f], a.profileId);
  for (const g of s.structure.goals ?? []) if (GOAL_KINDS.includes(g.kind) && g.target > 0) await a.dal.insert('goals', { id: randomUUID(), kind: g.kind, target: g.target, active: true, created_by: a.profileId });
  let lessons = 0, skipped = 0;
  const names = await namesHere(a);
  for (const l of s.lessons) {
    if (lessonProblem(String(l?.tried), names)) { skipped++; continue; }
    await addLesson(a, l, 'seed'); lessons++;
  }
  await appendAudit(a.dal, { actor: a.profileId, action: 'seed.applied', entity: `tenant:${a.dal.tenantId}`, after: { lessons, skipped } });
  return { lessons, skipped };
}
