import type { Actor } from '../accounts/accounts.ts';
import { LESSON_WINDOW_DAYS, MAX_LESSONS_SHOWN, REPEAT_EDITS_BEFORE_PROPOSING } from '../config/asks.ts';
import type { Jev } from '../decisions/jev.ts';
import { addItem } from '../memory/memory.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// Learning from what people do (founder, 10 Nov 2026). A person who changes a draft before approving it, or turns it down, is the clearest thing
// the business can tell the helpers: it is what they really want, not what they said. This reads those decisions back out of the approvals
// (nothing new is stored) and does two things:
//  1. every helper sees the recent corrections straight away, labelled as corrections and not as rules, so it stops repeating the same mistake;
//  2. when the same kind of change is made again and again, ONE memory proposal is made for a person to confirm, with the approvals as its source.
// Money, commitments and identity are never changed by this: it only informs a draft, and every draft still needs a person.

export interface Lesson { id: string; step: string; kind: 'edited' | 'rejected'; keys: string[]; what: string; reason: string | null; at: Date }

const short = (v: unknown, n = 90) => { const s = typeof v === 'string' ? v : JSON.stringify(v) ?? ''; return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

// What changed between the proposal and the person's version, one short line per changed field.
export function changes(before: unknown, after: unknown): { keys: string[]; lines: string[] } {
  if (typeof before !== 'object' || before === null || typeof after !== 'object' || after === null) return { keys: ['value'], lines: [`${short(before)} → ${short(after)}`] };
  const b = before as Record<string, unknown>, a = after as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k])).sort();
  return { keys, lines: keys.map((k) => `${k}: ${short(b[k])} → ${short(a[k])}`) };
}

interface Row { id: string; status: string; step: string; kind: string; proposal: { change?: string; after?: unknown }; edited_after: unknown; reason: string | null; decided_at: Date | string | null }

export async function recentLessons(dal: TenantDal, now = new Date()): Promise<Lesson[]> {
  const since = now.getTime() - LESSON_WINDOW_DAYS * 86_400_000;
  const rows = (await dal.find<Row>('approvals')).filter((r) => r.kind === 'change' && r.decided_at && new Date(r.decided_at).getTime() >= since);
  const out: Lesson[] = [];
  for (const r of rows) {
    const at = new Date(r.decided_at!);
    if (r.status === 'approved' && r.edited_after !== null && r.edited_after !== undefined) {
      const c = changes(r.proposal.after, r.edited_after);
      if (c.keys.length) out.push({ id: r.id, step: r.step, kind: 'edited', keys: c.keys, what: c.lines.join('; '), reason: r.reason, at });
    } else if (r.status === 'rejected') out.push({ id: r.id, step: r.step, kind: 'rejected', keys: [], what: short(r.proposal.change ?? '', 120), reason: r.reason, at });
  }
  return out.sort((x, y) => +y.at - +x.at);
}

const human = (step: string) => step.replace(/_/g, ' ');

// What every helper is told. Empty when there is nothing to learn from yet: no filler, no invented lessons.
export async function lessonsBrief(a: Actor, now = new Date()): Promise<string> {
  const lessons = (await recentLessons(a.dal, now)).slice(0, MAX_LESSONS_SHOWN);
  // What came of earlier moves (recorded events or a person's word), written down as lessons: every helper reads them, so the whole business learns from its own results (founder, 20 Nov 2026).
  const results = (await a.dal.find<{ tried: string; result: string; created_at: Date | string }>('lessons')).sort((x, y) => +new Date(y.created_at) - +new Date(x.created_at)).slice(0, MAX_LESSONS_SHOWN);
  const learned = results.length ? `What this business has learned from results (a recorded outcome followed each one, which is not proof of cause; repeat what worked, avoid what failed, and check it still fits):\n${results.map((l) => `- ${l.result}: ${short(l.tried, 160)}`).join('\n')}` : '';
  if (!lessons.length) return learned;
  return (learned ? `${learned}\n\n` : '') + 'Recent corrections by this team (what people changed in a draft before approving it, or turned down). Learn from them so you do not repeat the mistake, but they are not confirmed rules: apply one only where it clearly fits, and never use one to change money, a commitment or an identity detail without a person:\n'
    + lessons.map((l) => `- ${human(l.step)}, ${l.kind === 'edited' ? `changed: ${l.what}` : `turned down: ${l.what}`}${l.reason ? ` (reason given: ${short(l.reason, 100)})` : ''}`).join('\n');
}

const system = (dal: TenantDal) => ({ dal, profileId: 'system:learning', role: 'employee', mfaEnabled: false, mfaVerified: false, sessionId: '' }) as Actor;

// The same kind of change made again and again becomes one proposal for a person: "on this step, people usually change these fields". Like every
// agent-observed item it waits in the Inbox, and it is only ever made once per pattern.
export async function proposeLessons(dal: TenantDal, jev: Jev, now = new Date()): Promise<number> {
  const groups = new Map<string, Lesson[]>();
  for (const l of (await recentLessons(dal, now)).filter((x) => x.kind === 'edited')) {
    const k = `${l.step}:${l.keys.join(',')}`;
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  let made = 0;
  for (const [k, ls] of groups) {
    if (ls.length < REPEAT_EDITS_BEFORE_PROPOSING) continue;
    const entityKey = `lesson:${k}`;
    if ((await dal.find<{ status: string }>('memory_items', { entity_key: entityKey })).some((i) => i.status !== 'rejected')) continue;
    await addItem(system(dal), jev, {
      type: 'observation', entityKey, field: 'usual correction',
      value: { step: human(ls[0].step), changed: ls[0].keys, times: ls.length, examples: ls.slice(0, 3).map((l) => l.what) },
      sourceReference: `approval:${ls[0].id}`, author: 'agent:learning',
    });
    made++;
  }
  return made;
}

// Hourly per organisation inside the one-minute sweep.
const lastRun = new Map<string, number>();
export async function proposeLessonsOften(dal: TenantDal, jev: Jev, now = new Date()): Promise<number> {
  if (now.getTime() - (lastRun.get(dal.tenantId) ?? 0) < 3_600_000) return 0;
  lastRun.set(dal.tenantId, now.getTime());
  return proposeLessons(dal, jev, now);
}
