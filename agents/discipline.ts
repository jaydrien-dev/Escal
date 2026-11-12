import { appendAudit } from '../audit/audit.ts';
import { MAX_LESSONS_IN_PROMPT, STOP_AFTER_FAILURES } from '../config/asks.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// The parts of CLAUDE.md's Loop Engineering Operating Rules that every helper shares, whether it runs on its own (agents/loops.ts), works a job when asked
// (agents/team.ts) or answers in a chat (agents/chatloop.ts). Plain code, no model.

// Rule 4, circuit breaker for tool calls: the same call that failed twice is not run a third time, and a run of failures in a row ends the job.
export const BLOCKED = 'Error: that exact call has already failed twice, so it was not run again. Change what you ask for, use a different tool, or ask a person.';
export class RepeatGuard {
  private fails = new Map<string, number>();
  streak = 0; // failures in a row, any tool
  private key = (name: string, args: Record<string, unknown>) => `${name}:${JSON.stringify(args, Object.keys(args).sort())}`;
  blocked(name: string, args: Record<string, unknown>): boolean { return (this.fails.get(this.key(name, args)) ?? 0) >= STOP_AFTER_FAILURES; }
  failed(name: string, args: Record<string, unknown>): number { const k = this.key(name, args), n = (this.fails.get(k) ?? 0) + 1; this.fails.set(k, n); this.streak++; return n; }
  worked(): void { this.streak = 0; }
}

// Rule 5, compounding memory: a mistake the platform itself caught becomes a short rule that every later job and chat answer of that helper reads. The
// rule is written by the platform from a fixed set of wordings (never from customer text), kept in the audit log, and shown to the model as a list.
export const LESSONS = {
  unseenSource: 'Cite only sources that a tool showed you in this job; never write a source from memory.',
  noPlan: 'Call plan first, with short steps you can check, before using any other tool.',
  unaccountedStep: 'In the report, give an outcome (found, not_found or unclear) for every step of your plan, with the sources that back each one.',
  foundWithoutSource: 'Say a step is found only when you can cite a source you read for it; otherwise say not_found.',
  repeatedFailure: (tool: string) => `The tool ${tool} failed twice with the same input. Change the input, use another tool, or ask a person; do not repeat it.`,
  figures: 'Every number in a report must appear in something you read. Do not estimate or round to a figure you were not shown.',
} as const;

export async function recordLesson(dal: TenantDal, agent: string, text: string): Promise<void> {
  const mine = (await dal.find<{ after: { agent?: string; text?: string } | null }>('audit_log', { action: 'agent.lesson' })).filter((e) => e.after?.agent === agent);
  if (mine.some((e) => e.after?.text === text)) return;
  await appendAudit(dal, { actor: 'system:lessons', action: 'agent.lesson', entity: `agent:${agent}`, after: { agent, text: text.slice(0, 200) } });
}

export async function lessonsBlock(dal: TenantDal, agent: string): Promise<string> {
  const mine = (await dal.find<{ after: { agent?: string; text?: string } | null; at: Date | string }>('audit_log', { action: 'agent.lesson' }))
    .filter((e) => e.after?.agent === agent && e.after.text).sort((x, y) => +new Date(y.at) - +new Date(x.at)).slice(0, MAX_LESSONS_IN_PROMPT);
  return mine.length ? `\nRules learned from earlier jobs in this business (follow them):\n${mine.map((e) => `- ${e.after!.text}`).join('\n')}\n` : '';
}
