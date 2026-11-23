import { randomUUID } from 'node:crypto';
import type { Actor } from '../accounts/accounts.ts';
import { CHANNEL_KEYS, CHANNELS, checkPost, type PostParts } from '../marketing/channels.ts';
import type { ChatTool, ToolCtx } from './chattools.ts';
import { emit, NONE } from './core.ts';
import type { ToolSpec } from './llm.ts';
import type { Ctx, Tool } from './team.ts';

// Marketing's tool (founder, 17 Nov 2026): a helper writes the post itself; this checks it against what the channel accepts, files it and asks a person. It publishes nothing and has no connection to any channel:
// "Do it" means approved to post, and the card says plainly that a person posts it until a connection exists. A post with no record behind it is labelled so, never passed off as grounded.
const str = (v: unknown, max = 3000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 300)).filter(Boolean) : []);

const SPEC: ToolSpec = {
  name: 'save_post_draft',
  description: `Save a post you wrote for a person to approve. The platform checks it against the channel's limits and tells you what to fix. Channels: ${CHANNEL_KEYS.map((k) => `${k} (${CHANNELS[k].label})`).join('; ')}. For a search ad give headlines and descriptions; for the others give body. Say who it is for and what it should achieve. basis = the [ref]s of the records you read to write it; with none, the post is marked as not backed by a record. This publishes nothing by itself: say so. Never invent prices, offers, results or reviews.`,
  parameters: {
    type: 'object',
    properties: {
      channel: { type: 'string', enum: CHANNEL_KEYS }, goal: { type: 'string', description: 'what the post should achieve, one sentence' }, audience: { type: 'string', description: 'who it is for' },
      body: { type: 'string' }, headlines: { type: 'array', items: { type: 'string' } }, descriptions: { type: 'array', items: { type: 'string' } },
      basis: { type: 'array', items: { type: 'string' }, description: 'refs of the records the post rests on' },
    },
    required: ['channel', 'goal', 'audience'],
  },
};

async function save(a: Actor, seen: Set<string>, args: Record<string, unknown>): Promise<string> {
  const channel = str(args.channel, 60), goal = str(args.goal, 300), audience = str(args.audience, 300);
  if (!goal || !audience) return 'Error: say what the post should achieve and who it is for.';
  const parts: PostParts = { body: str(args.body) || undefined, headlines: list(args.headlines), descriptions: list(args.descriptions) };
  const bad = checkPost(channel, parts);
  if (bad.length) return `Not saved. Fix this and call again: ${bad.join(' ')}`;
  const ref = (s: string) => s.replace(/^\[|\]$/g, '');
  const basis = list(args.basis).map(ref), unread = basis.filter((r) => !seen.has(r));
  if (unread.length) return `Not saved. You cited ${unread.join(', ')} but did not read ${unread.length === 1 ? 'it' : 'them'} in this job. Read it, or leave it out.`;
  const c = CHANNELS[channel], id = randomUUID();
  const grounded = basis.length > 0;
  await emit(a, 'marketing', {
    id, kind: 'post_draft', v: NONE,
    content: { channel, goal, audience, ...parts, basis, grounded, status: 'draft' },
    card: {
      step: 'post_draft',
      change: `${c.label} for ${audience}: ${goal}`, before: null, after: parts.body ? { text: parts.body } : { headlines: parts.headlines, descriptions: parts.descriptions },
      source: { type: 'agent_output', ref: `agent_output:${id}`, link: '/inbox' },
      confidence: { score: 'pending', reason: grounded ? 'Written from the records cited; a person reads it.' : 'Not backed by a record: nothing on file was cited. A person reads it.' },
      suggested_action: 'edit',
    },
  });
  seen.add(`agent_output:${id}`); // what the helper just saved may be cited in its report (found live, 23 Nov: citing it made the job "stopped")
  return `Saved as a draft waiting for a person [agent_output:${id}]. ${c.note} Nothing was published yet. After "Do it" it goes out only if sending is on and the channel is connected; otherwise a person posts it, and the record says which.${grounded ? '' : ' It is marked as not backed by a record.'}`;
}


// --- The rest of what Marketing makes: positioning, a calendar, site text, an outreach list; and the result of a post ---------------------------------------------------
// These are the business's own working papers. They go nowhere and need no approval, but each is saved with what it rests on, and a list of people to approach is only ever from pages the helper really opened.
const DOC_KINDS = ['positioning', 'calendar', 'site_text', 'outreach_list'] as const;
const DOC: ToolSpec = {
  name: 'save_marketing_doc',
  description: 'Save a marketing working paper. kind: positioning (who it is for, the problem, why this business, one-line promise: give markdown), calendar (give entries: date YYYY-MM-DD from today on, channel, idea; at most 60), site_text (the words of a one-page site: give sections with heading and text), outreach_list (people or places to approach: give rows with name, why and source = the address of a public page you really opened). basis = refs you read. Nothing is sent or posted. Never invent a person, a price or a result.',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...DOC_KINDS] }, title: { type: 'string' }, markdown: { type: 'string' },
      entries: { type: 'array', items: { type: 'object', properties: { date: { type: 'string' }, channel: { type: 'string', enum: CHANNEL_KEYS }, idea: { type: 'string' } }, required: ['date', 'channel', 'idea'] } },
      sections: { type: 'array', items: { type: 'object', properties: { heading: { type: 'string' }, text: { type: 'string' } }, required: ['heading', 'text'] } },
      rows: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, why: { type: 'string' }, source: { type: 'string' } }, required: ['name', 'why', 'source'] } },
      basis: { type: 'array', items: { type: 'string' } },
    },
    required: ['kind', 'title'],
  },
};
type Obj = Record<string, unknown>;
const objs = (v: unknown, max: number): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === 'object').slice(0, max) : []);

export async function saveMarketingDoc(a: Actor, seen: Set<string>, args: Record<string, unknown>, now = new Date()): Promise<string> {
  const kind = str(args.kind, 30), title = str(args.title, 120);
  if (!(DOC_KINDS as readonly string[]).includes(kind) || !title) return `Error: kind must be one of ${DOC_KINDS.join(', ')} and it needs a title.`;
  const basis = list(args.basis).map((s) => s.replace(/^\[|\]$/g, '')), unread = basis.filter((r) => !seen.has(r));
  if (unread.length) return `Not saved. You cited ${unread.join(', ')} but did not read ${unread.length === 1 ? 'it' : 'them'} in this job.`;
  let content: Obj, bad: string[] = [];
  if (kind === 'positioning') {
    const markdown = str(args.markdown, 20_000);
    if (markdown.length < 80) bad.push('A positioning paper needs real content: who it is for, the problem, why this business, a one-line promise.');
    content = { markdown };
  } else if (kind === 'calendar') {
    const today = now.toISOString().slice(0, 10), entries = objs(args.entries, 60).map((e) => ({ date: str(e.date, 10), channel: str(e.channel, 40), idea: str(e.idea, 300) }));
    if (!entries.length) bad.push('A calendar needs at least one entry.');
    for (const e of entries) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date) || Number.isNaN(Date.parse(e.date))) bad.push(`"${e.date}" is not a date (YYYY-MM-DD).`);
      else if (e.date < today) bad.push(`${e.date} is in the past.`);
      if (!CHANNELS[e.channel]) bad.push(`"${e.channel}" is not a channel I know.`);
      if (!e.idea) bad.push(`The entry for ${e.date} has no idea.`);
    }
    content = { entries: entries.sort((x, y) => x.date.localeCompare(y.date)) };
  } else if (kind === 'site_text') {
    const sections = objs(args.sections, 12).map((s) => ({ heading: str(s.heading, 100), text: str(s.text, 2000) }));
    if (!sections.length || sections.some((s) => !s.heading || !s.text)) bad.push('Every section needs a heading and text, and there must be at least one.');
    content = { sections };
  } else {
    const rows = objs(args.rows, 100).map((r) => ({ name: str(r.name, 120), why: str(r.why, 300), source: str(r.source, 300) }));
    if (!rows.length) bad.push('An outreach list needs at least one row.');
    const opened = [...seen].join('\n');
    for (const r of rows) {
      if (!r.name || !r.why) bad.push('Every row needs a name and why.');
      else if (!/^https?:\/\//.test(r.source) || !opened.includes(r.source)) bad.push(`"${r.name}": the source must be the address of a public page you opened in this job.`);
    }
    content = { rows };
  }
  bad = [...new Set(bad)];
  if (bad.length) return `Not saved. Fix this and call again: ${bad.join(' ')}`;
  const id = randomUUID(), grounded = basis.length > 0 || kind === 'outreach_list';
  await emit(a, 'marketing', { id, kind: 'marketing_doc', v: NONE, content: { doc: kind, title, ...content, basis, grounded, status: 'draft' } });
  seen.add(`agent_output:${id}`);
  return `Saved the ${kind.replace('_', ' ')} "${title}" [agent_output:${id}]. It goes nowhere and nothing was posted.${grounded ? '' : ' It is marked as not backed by a record.'}`;
}

const RESULT: ToolSpec = {
  name: 'record_post_result',
  description: 'Record what a person told you happened after a post, in their own numbers (reach, replies, enquiries, sales). Only record numbers a person gave you in this chat; never estimate. post = the [agent_output:...] ref of the post. said_by = who said it.',
  parameters: { type: 'object', properties: { post: { type: 'string' }, said_by: { type: 'string' }, reach: { type: 'number' }, replies: { type: 'number' }, enquiries: { type: 'number' }, sales: { type: 'number' }, note: { type: 'string' } }, required: ['post', 'said_by'] },
};
async function saveResult(a: Actor, args: Record<string, unknown>): Promise<string> {
  const id = str(args.post, 80).replace(/^\[|\]$/g, '').replace(/^agent_output:/, '');
  const [post] = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? await a.dal.find<{ id: string }>('agent_outputs', { id, kind: 'post_draft' }) : [];
  if (!post) return 'Error: no post has that ref.';
  const who = str(args.said_by, 80);
  if (!who) return 'Error: say who gave the numbers.';
  const nums: Record<string, number> = {};
  for (const k of ['reach', 'replies', 'enquiries', 'sales']) if (typeof args[k] === 'number' && Number.isFinite(args[k]) && (args[k] as number) >= 0) nums[k] = args[k] as number;
  if (!Object.keys(nums).length) return 'Error: no numbers were given. Record only numbers a person gave you.';
  await emit(a, 'marketing', { kind: 'post_result', v: NONE, content: { post_id: id, ...nums, note: str(args.note, 300), said_by: who } });
  return `Recorded ${Object.entries(nums).map(([k, v]) => `${k} ${v}`).join(', ')} for the post, as the word of ${who}.`;
}

export const savePostDraftTool: Tool = { spec: SPEC, run: (args, c: Ctx) => save(c.a, c.seen, args) };
export const saveMarketingDocTool: Tool = { spec: DOC, run: (args, c: Ctx) => saveMarketingDoc(c.a, c.seen, args) };
export const recordPostResultTool: Tool = { spec: RESULT, run: (args, c: Ctx) => saveResult(c.a, args) };
export const CHAT_MARKETING_TOOLS: ChatTool[] = [
  { spec: SPEC, run: (args, c: ToolCtx) => save(c.a, c.seen, args) }, { spec: DOC, run: (args, c: ToolCtx) => saveMarketingDoc(c.a, c.seen, args) }, { spec: RESULT, run: (args, c: ToolCtx) => saveResult(c.a, args) },
];
