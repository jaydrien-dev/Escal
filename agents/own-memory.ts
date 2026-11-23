import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import type { Agent } from './capabilities.ts';

// Each helper keeps a memory of its own (founder, 16 Nov 2026: "each agent should have its own memory ... they should all be individual agents"). It holds what that helper chose to remember
// from the work it did, and, for the Admin, an overview of the whole business that it keeps up to date. Another helper never reads it as its own. It is not the business memory
// (documents, facts, approvals): that stays shared and checked. Entries are only ever added; the newest overview replaces the older one when read.
// Conversations (founder, 23 Nov 2026: "make sure they can remember conversations they had with other agents"): what a helper said to a colleague and what the colleague said back, kept by the platform
// from the hand-offs themselves (no model writes it), shown to that helper on its next jobs.
// ponytail: stored as audit entries, like the helpers' rules (agents/discipline.ts); a table of its own when a helper's memory needs search or editing by a person.
export type MemKind = 'note' | 'overview' | 'talk';
const NOTES_SHOWN = 10, TALKS_SHOWN = 8;

export async function remember(dal: TenantDal, agent: Agent, kind: MemKind, text: string, about?: string): Promise<void> {
  const t = text.trim().slice(0, kind === 'overview' ? 1500 : 400);
  if (!t) return;
  await appendAudit(dal, { actor: `agent:${agent}`, action: 'agent.memory', entity: `agent:${agent}`, after: { agent, kind, text: t, ...(about && { about: about.slice(0, 80) }) } });
}

// Chats that ran before conversations were kept (founder, 23 Nov 2026: cover old chats): each finished job one helper handed to another is a talk both of them had, read back from the records (who
// handed what over, what came back). Done once per job (an audit marker), oldest first; only the newest few per helper are written, since a helper is only shown a handful. No model writes it.
export async function backfillTalks(dal: TenantDal): Promise<number> {
  const tasks = await dal.find<{ id: string; agent: string; goal: string; parent_id: string | null; status: string; result: { summary?: string } | null; created_at: Date | string }>('agent_tasks');
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const marked = new Set((await dal.find<{ entity: string }>('audit_log', { action: 'agent.talk_backfilled' })).map((e) => e.entity));
  const kids = tasks.filter((t) => t.parent_id && byId.has(t.parent_id) && !marked.has(`agent_task:${t.id}`) && (t.status === 'done' || t.status === 'failed')).sort((x, y) => +new Date(x.created_at) - +new Date(y.created_at));
  if (!kids.length) return 0;
  const name = (g: string) => g.charAt(0).toUpperCase() + g.slice(1);
  const lines = new Map<string, string[]>();
  for (const k of kids) {
    const p = byId.get(k.parent_id!)!, asked = k.goal.split('\n')[0].slice(0, 120), back = (k.result?.summary ?? k.status).slice(0, 160);
    if (p.agent === k.agent) continue;
    (lines.get(p.agent) ?? lines.set(p.agent, []).get(p.agent)!).push(`I asked the ${name(k.agent)} helper: ${asked} They said: ${back}`);
    (lines.get(k.agent) ?? lines.set(k.agent, []).get(k.agent)!).push(`The ${name(p.agent)} helper asked me: ${asked} I said: ${back}`);
  }
  for (const [g, ls] of lines) for (const l of ls.slice(-TALKS_SHOWN)) await remember(dal, g as Agent, 'talk', l, 'earlier work');
  for (const k of kids) await appendAudit(dal, { actor: 'system:memory', action: 'agent.talk_backfilled', entity: `agent_task:${k.id}` });
  return kids.length;
}

interface Entry { after: { agent?: string; kind?: MemKind; text?: string; about?: string } | null; at: Date | string }
export async function memoryOf(dal: TenantDal, agent: Agent): Promise<{ overview: string; notes: { text: string; about?: string }[]; talks: { text: string; about?: string }[] }> {
  const mine = (await dal.find<Entry>('audit_log', { action: 'agent.memory' })).filter((e) => e.after?.agent === agent && e.after.text).sort((x, y) => +new Date(y.at) - +new Date(x.at));
  const some = (kind: MemKind, n: number) => mine.filter((e) => e.after!.kind === kind).slice(0, n).map((e) => ({ text: e.after!.text!, about: e.after!.about }));
  return { overview: mine.find((e) => e.after!.kind === 'overview')?.after!.text ?? '', notes: some('note', NOTES_SHOWN), talks: some('talk', TALKS_SHOWN) };
}

/** What the helper is told about its own memory. Empty when there is nothing yet. */
export async function memoryBlock(dal: TenantDal, agent: Agent): Promise<string> {
  const m = await memoryOf(dal, agent);
  if (!m.overview && !m.notes.length && !m.talks.length) return '';
  const line = (n: { text: string; about?: string }) => `- ${n.about ? `(${n.about}) ` : ''}${n.text}`;
  return `\nYour own memory (what you chose to remember from earlier work; check it against the records before relying on it):\n${m.overview ? `Your overview of the business:\n${m.overview}\n` : ''}${m.notes.map(line).join('\n')}\n${m.talks.length ? `What you talked over with your colleagues (newest first; do not ask them again for what they already told you):\n${m.talks.map(line).join('\n')}\n` : ''}`;
}
