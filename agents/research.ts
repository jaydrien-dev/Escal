import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { attachEvidence, node, say, type Evidence } from '../strategy/strategy.ts';
import { emit, gate, NONE } from './core.ts';

// Research agent (spec 6.4): looks into a topic without anyone watching, and reports with sources.
// Own pause switch and own workflow. It proposes nothing and acts on nothing: a summary lands in the chat,
// evidence is attached to a node as a note, and a person still decides every go.

export interface Researcher { (topic: string): Promise<{ summary: string; evidence: Evidence[] }> }

export async function startResearch(a: Actor, topic: string, nodeId?: string) {
  await gate(a, 'research');
  if (!topic.trim()) throw new AccountError('say what to look into');
  if (nodeId) await node(a, nodeId);
  const id = randomUUID();
  await a.dal.insert('research_jobs', { id, topic, node_id: nodeId ?? null, created_by: a.profileId });
  await say(a, 'agent', `I have started looking into "${topic}". I will post here when I am done.`, { nodeId });
  return id;
}

// Run by a worker with no one watching. In-app only: the summary lands in the chat (the channel is an open decision).
// Evidence needs a source. A failed job says so in the chat instead of going quiet.
export async function runResearch(a: Actor, jobId: string, research: Researcher) {
  await gate(a, 'research');
  const [job] = await a.dal.find<{ id: string; topic: string; node_id: string | null; status: string }>('research_jobs', { id: jobId });
  if (!job || job.status !== 'queued') throw new AccountError('no queued research with that id');
  await a.dal.update('research_jobs', { status: 'running' }, { id: job.id });
  try {
    const r = await research(job.topic);
    if (!r.summary.trim() || r.evidence.some((e) => !e.ref.trim() || !e.note.trim())) throw new AccountError('the research came back without a summary or without a source');
    await a.dal.update('research_jobs', { status: 'done', summary: r.summary }, { id: job.id });
    for (const e of r.evidence) if (job.node_id) await attachEvidence(a, job.node_id, e);
    await say(a, 'agent', `Research on "${job.topic}" is done. ${r.summary}${job.node_id ? ' I attached the evidence to the node.' : ''}`, { nodeId: job.node_id ?? undefined });
    await emit(a, 'research', { kind: 'research_summary', v: NONE, content: { job_id: job.id, topic: job.topic, summary: r.summary, evidence: r.evidence } });
  } catch (e) {
    await a.dal.update('research_jobs', { status: 'failed', summary: (e as Error).message }, { id: job.id });
    await say(a, 'agent', `Research on "${job.topic}" did not finish: ${(e as Error).message}`, { nodeId: job.node_id ?? undefined });
  }
}
