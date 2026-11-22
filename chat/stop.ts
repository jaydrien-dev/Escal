import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { requestStop } from '../portals/runner.ts';

// "Stop everything here" (founder, 19 Nov 2026): one button in a chat that stops what the team is doing for it, now. Waiting jobs are closed as stopped; a job that is running is asked to stop and does so at the start
// of its next turn (agents/team.ts looks for the request in the audit log, so it works from whichever process runs the job); a helper's browser or computer job in this chat is stopped the usual way.
// It stops what is going on at this moment. It is not the big red button: the helpers are not paused, so a new message or new client mail can start new work.
export const stopRequestedFor = (taskId: string) => ({ action: 'agent_task.stop_requested', entity: `agent_task:${taskId}` });

export async function stopThread(a: Actor, threadId: string): Promise<{ jobs: number; screens: number }> {
  const all = await a.dal.find<{ id: string; thread_id: string | null; parent_id: string | null; status: string; agent: string }>('agent_tasks');
  const mine = new Set(all.filter((t) => t.thread_id === threadId).map((t) => t.id));
  for (let grew = true; grew;) { grew = false; for (const t of all) if (t.parent_id && mine.has(t.parent_id) && !mine.has(t.id)) { mine.add(t.id); grew = true; } } // colleagues it brought in
  let jobs = 0, screens = 0;
  for (const t of all.filter((x) => mine.has(x.id) && (x.status === 'queued' || x.status === 'running'))) {
    await appendAudit(a.dal, { actor: a.profileId, ...stopRequestedFor(t.id), after: { agent: t.agent, was: t.status } });
    if (t.status === 'queued') await a.dal.update('agent_tasks', { status: 'stopped', result: { summary: 'A person stopped this before it started.', evidence: [] }, finished_at: new Date().toISOString() }, { id: t.id, status: 'queued' });
    jobs++;
  }
  for (const r of await a.dal.find<{ id: string; thread_id: string | null; status: string }>('portal_runs')) {
    if (r.thread_id === threadId && (r.status === 'running' || r.status === 'waiting_for_person')) { try { await requestStop(a, r.id); screens++; } catch { /* it ended by itself just now */ } }
  }
  await appendAudit(a.dal, { actor: a.profileId, action: 'chat.stop_all', entity: `chat_thread:${threadId}`, after: { jobs, screens } });
  await a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: jobs || screens ? `A person pressed Stop. ${jobs} job${jobs === 1 ? '' : 's'} and ${screens} browser or computer job${screens === 1 ? '' : 's'} told to stop. Anything already approved or sent is not undone.` : 'A person pressed Stop, but nothing was running here.', agent: 'admin', thread_id: threadId });
  return { jobs, screens };
}
