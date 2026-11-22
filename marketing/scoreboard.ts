import type { Actor } from '../accounts/accounts.ts';

// What marketing has really done, counted from what the platform recorded (founder, 17 Nov 2026): never estimated, and no number of "people reached" unless a person gave one.
export interface Score { prepared: number; approved: number; published: number; forPerson: number; results: number; enquiries: number }
export async function marketingScore(a: Actor): Promise<Score> {
  const outs = await a.dal.find<{ kind: string; approval_id: string | null; content: Record<string, unknown> }>('agent_outputs');
  const posts = outs.filter((o) => o.kind === 'post_draft'), events = outs.filter((o) => o.kind === 'post_event'), results = outs.filter((o) => o.kind === 'post_result');
  const approvals = new Set((await a.dal.find<{ id: string; status: string }>('approvals')).filter((x) => x.status === 'approved').map((x) => x.id));
  return {
    prepared: posts.length, approved: posts.filter((p) => p.approval_id && approvals.has(p.approval_id)).length,
    published: events.filter((e) => e.content.status === 'published').length, forPerson: events.filter((e) => e.content.status === 'for_a_person').length,
    results: results.length, enquiries: results.reduce((n, r) => n + (typeof r.content.enquiries === 'number' ? r.content.enquiries : 0), 0),
  };
}
