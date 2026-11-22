import { appendAudit } from '../audit/audit.ts';
import type { TenantDal } from '../tenancy/dal.ts';
import type { Agent } from './capabilities.ts';

// Each helper keeps a memory of its own (founder, 16 Nov 2026: "each agent should have its own memory ... they should all be individual agents"). It holds what that helper chose to remember
// from the work it did, and, for the Admin, an overview of the whole business that it keeps up to date. Another helper never reads it as its own. It is not the business memory
// (documents, facts, approvals): that stays shared and checked. Entries are only ever added; the newest overview replaces the older one when read.
// ponytail: stored as audit entries, like the helpers' rules (agents/discipline.ts); a table of its own when a helper's memory needs search or editing by a person.
export type MemKind = 'note' | 'overview';
const NOTES_SHOWN = 10;

export async function remember(dal: TenantDal, agent: Agent, kind: MemKind, text: string, about?: string): Promise<void> {
  const t = text.trim().slice(0, kind === 'overview' ? 1500 : 400);
  if (!t) return;
  await appendAudit(dal, { actor: `agent:${agent}`, action: 'agent.memory', entity: `agent:${agent}`, after: { agent, kind, text: t, ...(about && { about: about.slice(0, 80) }) } });
}

interface Entry { after: { agent?: string; kind?: MemKind; text?: string; about?: string } | null; at: Date | string }
export async function memoryOf(dal: TenantDal, agent: Agent): Promise<{ overview: string; notes: { text: string; about?: string }[] }> {
  const mine = (await dal.find<Entry>('audit_log', { action: 'agent.memory' })).filter((e) => e.after?.agent === agent && e.after.text).sort((x, y) => +new Date(y.at) - +new Date(x.at));
  return {
    overview: mine.find((e) => e.after!.kind === 'overview')?.after!.text ?? '',
    notes: mine.filter((e) => e.after!.kind === 'note').slice(0, NOTES_SHOWN).map((e) => ({ text: e.after!.text!, about: e.after!.about })),
  };
}

/** What the helper is told about its own memory. Empty when there is nothing yet. */
export async function memoryBlock(dal: TenantDal, agent: Agent): Promise<string> {
  const m = await memoryOf(dal, agent);
  if (!m.overview && !m.notes.length) return '';
  return `\nYour own memory (what you chose to remember from earlier work; check it against the records before relying on it):\n${m.overview ? `Your overview of the business:\n${m.overview}\n` : ''}${m.notes.map((n) => `- ${n.about ? `(${n.about}) ` : ''}${n.text}`).join('\n')}\n`;
}
