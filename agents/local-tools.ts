import { AccountError } from '../accounts/accounts.ts';
import { sendLocalJob } from '../connector/hub.ts';
import type { ChatTool, ToolCtx } from './chattools.ts';
import type { ToolSpec } from './llm.ts';
import type { Ctx, Tool } from './team.ts';

// A helper may ASK the owner's own computer (desktop app, Session 31) to do one typed job. It cannot start anything: the computer shows the owner the brief and the folder and runs nothing without the owner's "Do it" there,
// the folder and the coding agent must be ones the computer itself lists, and the result (a change for review) shows in Settings > Your computer. Nothing is merged or published.
const SPEC: ToolSpec = {
  name: 'ask_owner_computer',
  description: 'Ask the owner\'s own computer (the desktop app) to do one job in a project folder the owner chose: kind "list_folder" (names only, a harmless first test) or "agent" (a coding agent works on the brief and returns a change for review). It only asks: the owner must say Do it on their computer, and the result is NOT available to you now; never ask for the same thing twice (an earlier request may still be waiting for the owner, and a repeat is refused); say plainly that it was asked and is waiting for the owner.',
  parameters: { type: 'object', properties: { kind: { type: 'string', enum: ['list_folder', 'agent'] }, folder: { type: 'string', description: 'a folder name the owner gave on their computer' }, agent: { type: 'string', enum: ['claude', 'codex'] }, brief: { type: 'string', description: 'for an agent: what to do, in plain words' }, minutes: { type: 'number', description: 'time limit, 1 to 60' } }, required: ['kind', 'folder'] },
};
const s = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
async function ask(a: Ctx['a'], by: string, args: Record<string, unknown>): Promise<string> {
  try {
    await sendLocalJob(a, { kind: s(args.kind, 20), folder: s(args.folder, 60), agent: s(args.agent, 20) || undefined, brief: s(args.brief, 4000), minutes: Number(args.minutes) || 10, by });
    return 'Sent. A dialog now appears in the owner\'s desktop app asking Do it or Not this. Nothing has run yet. The result (a summary and a change to review) will show in Settings > Your computer, not here; you cannot see it. Tell the owner exactly that, do not ask again, and do not invent steps such as checking folders.';
  } catch (e) { return `Not asked. ${e instanceof AccountError || e instanceof Error ? e.message : 'It did not work.'}`; }
}
export const askOwnerComputerTool: Tool = { spec: SPEC, run: (args, c) => ask(c.a, `agent:${c.task.agent}`, args) };
export const CHAT_LOCAL_TOOLS: ChatTool[] = [{ spec: SPEC, run: (args, c: ToolCtx) => ask(c.a, 'agent:chat', args) }];
