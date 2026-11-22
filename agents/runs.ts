import { AccountError, requireAdmin, type Actor } from '../accounts/accounts.ts';
import { reject } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { randomUUID } from 'node:crypto';

// Rolling back a bad run (Session 26). An admin says a finished job went wrong; every card that job's helper put in front of a person during the run and that
// is STILL WAITING is withdrawn ("not done", with the reason). Anything already approved, sent or filed is not touched: undoing that is the action registry's job (Session 22).
// ponytail: a card is tied to a run by helper and time window (no run id on a card yet); a second job of the same helper running at the same moment shares the window.
export async function rollbackRun(a: Actor, taskId: string, why = 'This run was marked as wrong.'): Promise<{ withdrawn: number }> {
  await requireAdmin(a);
  const [t] = await a.dal.find<{ id: string; agent: string; thread_id: string | null; status: string; started_at: Date | string | null; finished_at: Date | string | null; created_at: Date | string }>('agent_tasks', { id: taskId });
  if (!t) throw new AccountError('That job is not there.');
  if (t.status === 'queued' || t.status === 'running') throw new AccountError('That job is still going. Stop it first.');
  if ((await a.dal.find('audit_log', { action: 'agent_task.rolled_back', entity: `agent_task:${taskId}` })).length) throw new AccountError('That run was already rolled back.');
  const from = +new Date(t.started_at ?? t.created_at), to = +new Date(t.finished_at ?? Date.now());
  let withdrawn = 0;
  for (const o of await a.dal.find<{ agent: string; approval_id: string | null; created_at: Date | string }>('agent_outputs', { agent: t.agent })) {
    const at = +new Date(o.created_at);
    if (!o.approval_id || at < from || at > to) continue;
    const [ap] = await a.dal.find<{ status: string }>('approvals', { id: o.approval_id });
    if (ap?.status !== 'pending' && ap?.status !== 'escalated') continue;
    await reject(a, o.approval_id, `Withdrawn: ${why}`);
    withdrawn++;
  }
  await appendAudit(a.dal, { actor: a.profileId, action: 'agent_task.rolled_back', entity: `agent_task:${taskId}`, after: { withdrawn, why } });
  if (t.thread_id) await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: `A person marked this run as wrong. ${withdrawn ? `${withdrawn} waiting ${withdrawn === 1 ? 'item was' : 'items were'} withdrawn and not done.` : 'Nothing was waiting, so nothing needed withdrawing.'} Anything already approved or sent is not undone by this.`, agent: t.agent, thread_id: t.thread_id });
  return { withdrawn };
}
