import type { Actor } from '../accounts/accounts.ts';
import { AccountError } from '../accounts/accounts.ts';
import { addFlag, addRequirement, complianceOn, decideRequirement, listRequirements, OFF, readDay } from '../compliance/requirements.ts';
import type { ChatTool, ToolCtx } from './chattools.ts';
import type { ToolSpec } from './llm.ts';
import { sourcesFor } from './plan-tools.ts';
import type { Ctx, Tool } from './team.ts';

// Law and rules research tools (Session 19), behind the `compliance` switch. A helper records only what a public page it opened in this job says, with the page's address; the platform stamps the day it was read.
// Nothing here is a ruling: no tool says a business is compliant, and a person's own words confirm or dismiss a requirement.
const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const QUOTES = { type: 'array', items: { type: 'string' }, description: 'exact words the person wrote in this chat' };

const SAVE: ToolSpec = {
  name: 'save_requirement',
  description: 'Put on the list one thing a public page says the business must or may need to do (registration, a licence, tax registration, consumer, data-protection or advertising rules). Open the page first (use_site or read_page); source_url is that page\'s address. "what" is what the page asks, in plain words, never from memory and never a claim that the business meets it. not_known is what the page did not say. Nothing is called compliant.',
  parameters: { type: 'object', properties: { country: { type: 'string' }, topic: { type: 'string' }, what: { type: 'string' }, source_url: { type: 'string' }, not_known: { type: 'string' } }, required: ['country', 'topic', 'what', 'source_url'] },
};
const LIST: ToolSpec = { name: 'list_requirements', description: 'The requirements on the list (not dismissed), with the page each came from, the day it was read, what is not known and whether a person confirmed it. Read it before you add one, and before you prepare a message, post or quote.', parameters: { type: 'object', properties: { country: { type: 'string' } } } };
const DECIDE: ToolSpec = {
  name: 'decide_requirement',
  description: 'Mark a requirement confirmed (a person or a professional checked it) or dismissed (does not apply). This is the person\'s word: quote the exact words in which they said it. Never decide one on your own.',
  parameters: { type: 'object', properties: { id: { type: 'string', description: 'the id after requirement: in its ref' }, status: { type: 'string', enum: ['confirmed', 'dismissed'] }, note: { type: 'string' }, quotes: QUOTES }, required: ['id', 'status', 'quotes'] },
};
const FLAG: ToolSpec = {
  name: 'flag_against_requirement',
  description: 'Point out that something you read or prepared (a message, a post, a quote; cite its ref) may touch a requirement on the list, and say why in a line. A flag is a pointer for the person, not a ruling and not a block: the item still waits for them.',
  parameters: { type: 'object', properties: { requirement: { type: 'string', description: 'the id after requirement: in its ref' }, item: { type: 'string', description: 'the ref of the item, as you read it' }, why: { type: 'string' } }, required: ['requirement', 'item', 'why'] },
};

const idOf = (v: unknown) => str(v, 80).replace(/^\[|\]$/g, '').replace(/^requirement:/, '');

async function run(name: string, a: Actor, thread: string | null | undefined, seen: Set<string>, args: Record<string, unknown>): Promise<string> {
  if (!(await complianceOn(a))) return OFF;
  try {
    if (name === 'save_requirement') {
      const id = await addRequirement(a, { country: str(args.country, 60), topic: str(args.topic, 120), what: str(args.what, 1500), sourceUrl: str(args.source_url, 500), opened: seen, notKnown: str(args.not_known, 500), by: 'agent:research' });
      seen.add(`requirement:${id}`);
      return `Saved [requirement:${id}], read today from the page you opened. It is unconfirmed until a person says so. Nothing is called compliant.`;
    }
    if (name === 'list_requirements') {
      const rows = await listRequirements(a, str(args.country, 60) || undefined);
      for (const r of rows) seen.add(`requirement:${r.id}`);
      return rows.map((r) => `[requirement:${r.id}] ${r.country}, ${r.topic} (${r.status}): ${r.what} [page ${r.source_url}, read ${readDay(r.read_on)}]${r.not_known ? ` Not known: ${r.not_known}` : ''}`).join('\n') || 'No requirements on the list yet. Say so; do not fill the gap from memory.';
    }
    if (name === 'decide_requirement') {
      const s = await sourcesFor(a, thread, seen, { quotes: args.quotes });
      if ('error' in s) return `Not changed. ${s.error}`;
      const to = str(args.status, 10) === 'dismissed' ? 'dismissed' : 'confirmed';
      await decideRequirement(a, idOf(args.id), to, 'agent:research (the person\'s word)', s.refs[0], str(args.note));
      return `Marked ${to}, on the person's word. The platform cannot check it.`;
    }
    if (name === 'flag_against_requirement') {
      await addFlag(a, { requirementId: idOf(args.requirement), item: str(args.item, 200).replace(/^\[|\]$/g, ''), why: str(args.why), seen, by: 'agent:research' });
      return 'Flagged for the person. Nothing was blocked or sent; the item still waits for them.';
    }
  } catch (e) { if (e instanceof AccountError) return `Error: ${e.message}`; throw e; }
  return 'Error: unknown tool.';
}

const SPECS = [SAVE, LIST, DECIDE, FLAG];
export const COMPLIANCE_TOOLS: Tool[] = SPECS.map((spec) => ({ spec, run: (args, c: Ctx) => run(spec.name, c.a, c.task.thread_id, c.seen, args) }));
export const CHAT_COMPLIANCE_TOOLS: ChatTool[] = SPECS.map((spec) => ({ spec, run: (args, c: ToolCtx) => run(spec.name, c.a, c.threadId, c.seen, args) }));
export { run as runComplianceTool };
