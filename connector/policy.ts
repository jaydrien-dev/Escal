// What a local job may be (Session 31). Shared by the server and the owner's computer, so both sides refuse the same things. A job is typed fields, never a command line:
// the agent is a NAME from a short list (the computer maps it to a program of its own), the folder is a NAME the owner gave on their computer (the server never learns or sends a path).
export const KNOWN_AGENTS = ['claude', 'codex'] as const;
export const MAX_MINUTES = 60, MAX_BRIEF = 4000;
export interface LocalJob { id: string; kind: 'list_folder' | 'agent'; agent?: string; folder: string; brief: string; minutes: number }
export class JobRefused extends Error {}

const NAME = /^[\w .-]{1,60}$/;
export function checkJob(j: unknown): LocalJob {
  const o = (j ?? {}) as Record<string, unknown>;
  if (typeof o.id !== 'string' || !o.id) throw new JobRefused('The job has no id.');
  if (o.kind !== 'list_folder' && o.kind !== 'agent') throw new JobRefused('That kind of job is not one this computer does.');
  if (typeof o.folder !== 'string' || !NAME.test(o.folder)) throw new JobRefused('The folder must be one of the names you gave on this computer.');
  const brief = typeof o.brief === 'string' ? o.brief : '';
  if (brief.length > MAX_BRIEF) throw new JobRefused('The brief is too long.');
  const minutes = Number(o.minutes ?? 10);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) throw new JobRefused(`The time limit must be 1 to ${MAX_MINUTES} minutes.`);
  if (o.kind === 'agent') {
    if (!(KNOWN_AGENTS as readonly unknown[]).includes(o.agent)) throw new JobRefused('That coding agent is not on the allowed list.');
    if (!brief.trim()) throw new JobRefused('An agent job needs a brief.');
  }
  return { id: o.id, kind: o.kind, agent: o.kind === 'agent' ? (o.agent as string) : undefined, folder: o.folder, brief, minutes };
}
