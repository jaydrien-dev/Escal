import type { Actor } from '../accounts/accounts.ts';
import { LOST, stageList } from '../chat/clients.ts';
import { briefingBlock } from '../chat/briefing.ts';
import { lessonsBrief } from './lessons.ts';

// What every helper is given on every call (founder, 10 Nov 2026): how to think, and where the business's work stands. The stage list is read
// fresh each time from Settings, so when an admin changes it the helpers use the new list on their very next message; nothing is cached.

// How to reason, the same for every helper. It changes how well the model thinks, never what it is allowed to do.
export const REASONING = 'How to work: first work out what the person is really trying to achieve, not only the words they used. '
  + 'Separate what you know (on record, or said in this chat) from what you would have to assume, and from what is missing. Use what was said earlier in the chat: do not ask again for something already given. '
  + 'If the request is a different kind of job from what you usually do, or fits none of the usual shapes, do not give up or repeat a stock reply: say what you understood, what you can do about it, what stops the rest, and the closest useful next step. '
  + 'Ask at most one question, and only when the answer would change what you do; make it specific, and say what you will do once you have it. Otherwise proceed on a stated assumption and say it. '
  + 'Weigh the options when there is more than one, and recommend one with a reason. Check any figure against what you were given before you state it. '
  + 'Say what the person should do next, in a few plain words. Be concise, concrete and specific to this business; no filler.';

// The one list of stages for the whole business, in order, and, in a client session, where this client is and what comes next.
export async function stageBrief(a: Actor, threadId?: string | null): Promise<string> {
  const stages = await stageList(a);
  let out = `Where the work stands: this business moves every client through these stages, in this order: ${stages.join(' → ')}. ${LOST} is outside the line (a client can end there from any stage). `
    + 'The business named the stages itself: read each name in its ordinary meaning and assume nothing more than the name says. A person moves a client between stages; you never move one and must not say you did. '
    + 'You may say which stage a client is at and suggest what the next stage needs, using the stage names exactly as written here.';
  const th = threadId ? (await a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId }))[0] : undefined;
  const client = th?.client_id ? (await a.dal.find<{ name: string; stage: string | null }>('counterparties', { id: th.client_id }))[0] : undefined;
  if (client) {
    const stage = client.stage ?? stages[0];
    const i = stages.indexOf(stage);
    out += ` This chat is about the client ${client.name}, who is at "${stage}"`
      + (stage === LOST ? ', which is outside the line, so nothing is next until a person moves them back.'
        : i < 0 ? ' (a stage no longer in the list, so a person should move them to one that is).'
        : i === stages.length - 1 ? ', the last stage: the work for this client is finished.'
        : `; the stage before it is ${i ? `"${stages[i - 1]}"` : 'none (it is the first)'} and the next is "${stages[i + 1]}".`);
  }
  return out;
}

// What a reply may use to be clearer. The chat turns this into real tables, steps and buttons (web/rich.ts); anything else stays plain text.
export const FORMAT = 'Format: use plain text. Where it makes a reply clearer you may use: a table (| a | b | with a |---|---| line under the heading row) for comparing things or lists of figures; '
  + '"- " bullets or "1. " steps; **bold** for the one thing that matters. A step diagram is a fenced block ```flow with one path per line, like "Received -> Quoted -> Confirmed". '
  + 'When you need the person to pick, use a fenced block ```choices (or ```choices multi to allow several) holding the question on the first line and 2 to 8 "- " options, each short; pressing one sends that option back to you as their message. '
  + 'Ask a choice question only when a pick really settles your next step; never use a table or diagram for something one sentence says.';

// How this platform's approve and send steps really work, so a helper never sends the person looking for "someone with send rights": they are that
// person. Whether sending is on is read live, but not here: the chat layer owns sending and registers it (no agent file may know about the send switch,
// tests/agents.test.ts). A helper cannot press any of these buttons; it can only tell the person what to do.
export interface PlatformFacts { sending: boolean; client?: { name: string; email: string | null } }
let facts: ((a: Actor, threadId?: string | null) => Promise<PlatformFacts>) | undefined;
export const registerPlatformFacts = (f: typeof facts) => { facts = f; };

export async function platformBrief(a: Actor, threadId?: string | null): Promise<string> {
  const f = facts ? await facts(a, threadId) : undefined;
  const on = f?.sending, c = f?.client;
  return 'How approving and sending work here: in a client chat, when the person asks for a quote in one line ("quote him 500 of <item> from <supplier> at 12% over cost", or with a price), the platform itself makes a preview with a "Do it" button and a "Not this" button. '
    + 'Pressing "Do it" is the approval: it is the person talking to you, or an admin, who presses it (the one who handles the client or any admin), so never tell them to find someone else with approval or send rights, and never say you approved, sent or moved anything yourself. '
    + 'The person can also answer a waiting preview by just saying so in the chat ("yes", "send it", "not this", "make it 15%"): that is the same decision as the button, made by them. '
    + (on === undefined ? 'Whether "Do it" also emails the client depends on a switch an admin sets in Settings and on a mail server; if you do not know, say so. '
    : `Sending to the client is ${on ? 'ON' : 'OFF'}: ${on ?`"Do it" also emails the approved text${c ? (c.email ? ` to ${c.name} at the address on record` : `, but ${c.name} has no email address on record, so nothing would go out until one is added on the client details page`) : ' to the client if they have an address on record'}.` : 'so "Do it" approves and moves the client to the next stage only, and the person sends the text themselves; an admin can switch sending on in Settings.'} `)
    + 'Much of real work happens once, "just this time": never turn something away because it is not on a price list, in a workflow or on a form. A one-off line can be quoted by telling the price (and the cost, if they want the margin worked out): in a client chat they say, for example, "quote 1 of <what it is> at 120 USD, cost 90", and the preview marks it as a one-off typed by a person. A small job or note can be added the same way. Offer the nearest way to do the thing, in plain words. '
    + 'A text you draft yourself in the chat is only a draft and has no button: when the person wants it approved, tell them the one-line request that makes the real preview, and name what is still missing for it (the item must have a price on record; a supplier if two have one; a price or a markup).';
}

export const brief = async (a: Actor, threadId?: string | null) => [REASONING, FORMAT, await stageBrief(a, threadId), await platformBrief(a, threadId), await lessonsBrief(a), await briefingBlock(a.dal, threadId)].filter(Boolean).join('\n');
