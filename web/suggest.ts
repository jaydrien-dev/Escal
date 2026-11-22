import type { Actor } from '../accounts/accounts.ts';
import { LOST } from '../chat/clients.ts';

// Suggested things to say, for the Home tab of the chat's screen panel: drawn from the state of the business, never from a model and never made up. A helper with nothing real to suggest
// shows its fixed starter phrases instead (web/screenview.ts fills the rest).
export type Hint = { key: 'quote' | 'followup' | 'alert'; vars: Record<string, string> };
const PER = 3;
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export async function homeHints(a: Actor, stages: string[]): Promise<Record<string, Hint[]>> {
  const out: Record<string, Hint[]> = {};
  const add = (agent: string, h: Hint) => { const l = (out[agent] ??= []); if (l.length < PER) l.push(h); };
  // Sales: clients at the first stage have had nothing sent yet; clients at the second are waiting on an answer.
  const clients = (await a.dal.find<{ name: string; type: string; stage: string | null }>('counterparties')).filter((c) => c.type === 'client' && c.stage !== LOST);
  for (const c of clients) { const i = stages.indexOf(c.stage ?? stages[0]); if (i === 0) add('sales', { key: 'quote', vars: { name: short(c.name, 30) } }); else if (i === 1) add('sales', { key: 'followup', vars: { name: short(c.name, 30) } }); }
  // Any helper: what its own standing checks have found and nobody has dealt with yet.
  const now = Date.now();
  for (const al of await a.dal.find<{ agent: string; summary: string; status: string; snooze_until: Date | string | null; urgent: boolean }>('loop_alerts')) {
    if (al.status !== 'open' || (al.snooze_until && +new Date(al.snooze_until) > now)) continue;
    add(al.agent, { key: 'alert', vars: { what: short(al.summary, 70) } });
  }
  return out;
}
