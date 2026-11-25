import type { Actor } from '../accounts/accounts.ts';
import { workingIn } from '../agents/history.ts';
import { stageList } from '../chat/clients.ts';

// The live picture on the chat's Home panel (founder, 21 Nov 2026): where the client is on the stage line, which helper is doing what right now, and the latest things that happened in
// this chat. Built only from records (state rows the helpers post, running jobs, stage changes in the audit log); nothing is guessed. A state older than ACTIVE_MS counts as idle.
const ACTIVE_MS = 120_000, EVENTS = 8;
type Row = { seq: number | string; content: string; label: string | null; agent: string | null; created_at: Date | string };
export interface Flow {
  stages: string[]; stage: string | null; client: string | null;
  actors: Record<string, { kind: string; detail: string }>;
  events: { agent: string | null; kind: string; detail: string; at: string }[];
}

export async function flowOf(a: Actor, threadId: string, now = new Date()): Promise<Flow> {
  const [th] = await a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId });
  const client = th?.client_id ? (await a.dal.find<{ name: string; stage: string | null }>('counterparties', { id: th.client_id }))[0] : undefined;
  const rows = (await a.dal.find<Row>('chat_messages', { thread_id: threadId })).filter((m) => m.label === 'state' && m.agent).sort((x, y) => Number(x.seq) - Number(y.seq)).slice(-40);
  const actors: Flow['actors'] = {};
  const parse = (m: Row) => { const [kind = 'thinking', ...rest] = m.content.split(':'); return { kind, detail: rest.join(':') }; };
  for (const m of rows) actors[m.agent!] = now.getTime() - +new Date(m.created_at) < ACTIVE_MS ? parse(m) : { kind: 'idle', detail: '' };
  for (const w of await workingIn(a, threadId, true)) actors[w.agent] = { kind: 'doing', detail: w.goal.slice(0, 400) }; // a job that is really running beats an old state
  const events: Flow['events'] = rows.map((m) => ({ agent: m.agent, ...parse(m), at: new Date(m.created_at).toISOString() }));
  if (th?.client_id) for (const e of await a.dal.find<{ at: Date | string; after: { stage?: string } | null }>('audit_log', { action: 'client.stage_changed', entity: `counterparty:${th.client_id}` })) events.push({ agent: null, kind: 'stage', detail: e.after?.stage ?? '', at: new Date(e.at).toISOString() });
  return { stages: await stageList(a), stage: client?.stage ?? null, client: client?.name ?? null, actors, events: events.sort((x, y) => +new Date(y.at) - +new Date(x.at)).slice(0, EVENTS) };
}
