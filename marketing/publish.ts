import { getApproval, onApproved, type ApprovalRow } from '../approvals/approvals.ts';
import type { Actor } from '../accounts/accounts.ts';
import { emit, NONE } from '../agents/core.ts';
import { appendAudit } from '../audit/audit.ts';
import { isEnabled } from '../config/flags.ts';
import { publish } from './connections.ts';

// When a person says "Do it" to a post, this is all that happens (founder, 17 Nov 2026). With sending on, the channel's keys set and an adapter for it, the post goes out; in every other case a person posts it and the
// record says so. Either way one `post_event` is written with the real outcome, so nothing is ever called posted that the platform did not do. A failure never throws back at the approval.
export type PostEvent = { post_id: string; status: 'published' | 'for_a_person'; reason: string | null; remote_id: string | null };

export async function applyPost(a: Actor, decided: ApprovalRow, env: Record<string, string | undefined> = process.env, net = {}): Promise<PostEvent> {
  const ap = await getApproval(a.dal, decided.id); // the card as it is now: a person's edit is on it
  const [post] = await a.dal.find<{ id: string; content: { channel: string; body?: string; headlines?: string[]; descriptions?: string[] } }>('agent_outputs', { approval_id: ap.id });
  if (!post) return { post_id: '', status: 'for_a_person', reason: 'The draft could not be found.', remote_id: null };
  let ev: PostEvent;
  try {
    const said = (ap.edited_after as { text?: unknown } | null)?.text, edited = typeof said === 'string' && said.trim() ? said : undefined; // a person's edit arrives as the card's fields
    const sending = await isEnabled(a.dal, 'third_party_send');
    const r = sending ? await publish(post.content.channel, { body: edited ?? post.content.body }, env, net) : { done: false as const, reason: 'Sending is switched off in Settings, so a person posts it.' };
    ev = r.done ? { post_id: post.id, status: 'published', reason: null, remote_id: r.id } : { post_id: post.id, status: 'for_a_person', reason: r.reason, remote_id: null };
  } catch (e) { ev = { post_id: post.id, status: 'for_a_person', reason: e instanceof Error ? e.message : 'The channel could not be reached.', remote_id: null }; }
  await emit(a, 'marketing', { kind: 'post_event', v: NONE, content: ev });
  await appendAudit(a.dal, { actor: 'agent:marketing', action: ev.status === 'published' ? 'post.published' : 'post.for_a_person', entity: `agent_output:${post.id}`, after: { channel: post.content.channel, reason: ev.reason, remote_id: ev.remote_id }, source: `approval:${ap.id}` });
  return ev;
}
onApproved('post_draft', async (a, ap) => { await applyPost(a, ap); });
