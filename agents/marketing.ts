import { AccountError, type Actor } from '../accounts/accounts.ts';
import { listCurrent } from '../memory/memory.ts';
import { emit, gate } from './core.ts';
import type { Writer } from './writer.ts';
import { hiddenByPrivacy } from '../memory/privacy.ts';

// Marketing (spec 6): campaign briefs and content drafts. Drafts only: nothing is published or sent.
// Brand and tone facts are current, unrestricted facts whose key starts with `brand/`; they are used and recorded.

async function brand(a: Actor) {
  return (await listCurrent(a, { type: 'fact' })).filter((i) => !hiddenByPrivacy(i) && i.entity_key?.startsWith('brand/'));
}
const guide = (b: Awaited<ReturnType<typeof brand>>) => (b.length ? b.map((i) => `${i.field}: ${String(i.value)}`).join('\n') : 'None on file. Keep the tone neutral.');

export async function draftBrief(a: Actor, writer: Writer, r: { goal: string; audience: string }) {
  await gate(a, 'marketing');
  if (!r.goal.trim() || !r.audience.trim()) throw new AccountError('a brief needs a goal and an audience');
  const b = await brand(a);
  const brief = await writer.write(
    'You write a short marketing campaign brief: goal, audience, key message, channels, and what to avoid. Plain text. Follow the brand notes. Do not invent facts, prices or offers.',
    `Goal: ${r.goal}\nAudience: ${r.audience}\nBrand notes:\n${guide(b)}`,
  );
  const out = await emit(a, 'marketing', {
    kind: 'campaign_brief', v: { model: writer.model, prompt: writer.promptVersion }, memoryItemIds: b.map((i) => i.id),
    content: { goal: r.goal, audience: r.audience, brief, status: 'draft' },
  });
  return { briefId: out.id, brief };
}

export async function draftContent(a: Actor, writer: Writer, briefId: string, channel: string) {
  await gate(a, 'marketing');
  const [b] = await a.dal.find<{ content: { brief: string } }>('agent_outputs', { id: briefId, kind: 'campaign_brief' });
  if (!b) throw new AccountError('no such campaign brief');
  const notes = await brand(a);
  const text = await writer.write(
    `You write one piece of marketing content for the channel "${channel}" from the brief. Plain text. Follow the brand notes. Do not invent facts, prices or offers.`,
    `Brief:\n${b.content.brief}\nBrand notes:\n${guide(notes)}`,
  );
  const out = await emit(a, 'marketing', {
    kind: 'content_draft', v: { model: writer.model, prompt: writer.promptVersion }, memoryItemIds: notes.map((i) => i.id),
    content: { brief_id: briefId, channel, text, status: 'draft' },
  });
  return { contentId: out.id, text };
}
