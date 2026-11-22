import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { UTC_OFFSET_HOURS, WORKDAY_END_HOUR, WORKDAY_START_HOUR } from '../config/asks.ts';
import { isEnabled } from '../config/flags.ts';
import { decide, type Jev, type JevQuestion } from '../decisions/jev.ts';
import type { Storage } from '../extraction/extract.ts';
import { addItem, listItems } from '../memory/memory.ts';
import { estimateTokens } from './context.ts';
import { readJson } from './llm.ts';

// The Secretary (founder, 11 Nov 2026): time and people. From a meeting transcript uploaded in a session chat it writes the minutes, the decisions and the
// action items, each citing the transcript lines it came from; it finds free time on the calendars that are connected; and it says what is on today.
// It reads and drafts. It never books, sends or promises anything: action items are records with an owner a person can confirm, anything promised or any
// price said in the meeting becomes a memory proposal that waits for a person, and a follow-up email is a draft with a card.

// --- Reading a transcript --------------------------------------------------------------------------------------------------------------------------------
// Plain text is taken as it is. WebVTT and SubRip (what Meet, Zoom and Teams export) lose their cue numbers and timing lines; each cue becomes
// "[mm:ss] Speaker: words", keeping who said it and when.
export function readTranscript(filename: string, bytes: Buffer): string[] {
  const raw = bytes.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  if (!/\.(vtt|srt)$/i.test(filename) && !/^WEBVTT/.test(raw)) return raw.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  const out: string[] = [];
  for (const cue of raw.split(/\n\s*\n/)) {
    const rows = cue.split('\n').map((l) => l.trim()).filter(Boolean);
    const at = rows.findIndex((l) => /-->/.test(l));
    if (at < 0) continue;
    const t = rows[at].match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,]\d+\s*-->/);
    const stamp = t ? `${t[1] && t[1] !== '0' && t[1] !== '00' ? `${Number(t[1])}:` : ''}${t[2].padStart(t[1] ? 2 : 1, '0')}:${t[3]}` : '';
    const text = rows.slice(at + 1).join(' ').replace(/<v\s+([^>]+)>/g, '$1: ').replace(/<[^>]+>/g, '').trim();
    if (text) out.push(`${stamp ? `[${stamp}] ` : ''}${text}`);
  }
  return out;
}

// Whether an uploaded file is a meeting transcript. A typed decision, so Jev makes it; unsure or down, it is treated as any other file.
export const TRANSCRIPT: JevQuestion = {
  type: 'choice',
  instructions: 'Is this file the transcript of a meeting or a call: people talking, usually with names or time stamps?',
  criteria: {
    transcript: 'A transcript or recording notes of a meeting, call or interview: spoken turns, often with speaker names and times',
    other: 'Anything else: a price list, an order, an invoice, an email, a contract, a report',
  },
};
export async function isTranscript(a: Actor, jev: Jev, filename: string, lines: string[]): Promise<boolean> {
  const d = await decide(a, jev, 'routing', TRANSCRIPT, { filename, start: lines.slice(0, 12).join('\n').slice(0, 900) }).catch(() => undefined);
  return !!d?.ok && d.label === 'transcript';
}

// --- Minutes -----------------------------------------------------------------------------------------------------------------------------------------------
export interface Minutes {
  title: string; summary: string;
  decisions: { text: string; lines: number[] }[];
  actions: { task: string; owner: string | null; due: string | null; dueDate: string | null; lines: number[] }[];
  commitments: { text: string; kind: 'money' | 'commitment' | 'identity'; lines: number[] }[];
  questions: { text: string; lines: number[] }[];
}
export type Ask = (prompt: string) => Promise<string>;

const PROMPT = (numbered: string, date: string) => `You write the minutes of a meeting from its transcript. Every line is numbered. Reply JSON only:
{"title":"<short title>","summary":"<3 to 6 plain sentences: what the meeting was about and what came out of it>",
"decisions":[{"text":"<what was decided>","lines":[<numbers>]}],
"actions":[{"task":"<what has to be done>","owner":"<the name as spoken, or null>","due":"<the deadline exactly as said, or null>","due_date":"<YYYY-MM-DD only if the date is stated in full, or certain from the meeting date, else null>","lines":[<numbers>]}],
"commitments":[{"text":"<a promise, a price, a quantity or a term that was mentioned>","kind":"money|commitment|identity","lines":[<numbers>]}],
"open_questions":[{"text":"<something raised and left unanswered>","lines":[<numbers>]}]}
Rules: use only what is said. Every item must cite the numbers of the lines it comes from. Never guess an owner or a date: if it was not said, use null. Leave out small talk. Meeting date: ${date}.

Transcript:
${numbered}`;

const lineNums = (v: unknown, max: number): number[] => (Array.isArray(v) ? [...new Set(v.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= max))].sort((x, y) => x - y) : []);
const text = (v: unknown, n = 400) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const isoDay = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

// Everything the model returns is checked: an item that cites no real line is dropped (no orphan values), and a date that is not a full date is not used.
export function validateMinutes(raw: unknown, total: number): Minutes {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (k: string) => (Array.isArray(r[k]) ? (r[k] as Record<string, unknown>[]) : []);
  return {
    title: text(r.title, 120), summary: text(r.summary, 1500),
    decisions: list('decisions').map((x) => ({ text: text(x.text), lines: lineNums(x.lines, total) })).filter((x) => x.text && x.lines.length),
    actions: list('actions').map((x) => ({ task: text(x.task), owner: text(x.owner, 80) || null, due: text(x.due, 80) || null, dueDate: isoDay(x.due_date), lines: lineNums(x.lines, total) })).filter((x) => x.task && x.lines.length),
    commitments: list('commitments').map((x) => ({ text: text(x.text), kind: (['money', 'commitment', 'identity'].includes(String(x.kind)) ? x.kind : 'commitment') as Minutes['commitments'][number]['kind'], lines: lineNums(x.lines, total) })).filter((x) => x.text && x.lines.length),
    questions: list('open_questions').map((x) => ({ text: text(x.text), lines: lineNums(x.lines, total) })).filter((x) => x.text && x.lines.length),
  };
}

const CHUNK_TOKENS = 20_000;
// A long transcript is read in parts (numbers stay global, so every citation points at the real line) and the parts are put together.
export async function minutesOf(lines: string[], date: string, ask: Ask): Promise<Minutes> {
  const parts: string[][] = [];
  let cur: string[] = [], size = 0;
  lines.forEach((l, i) => { const row = `${i + 1}: ${l}`; if (size + estimateTokens(row) > CHUNK_TOKENS && cur.length) { parts.push(cur); cur = []; size = 0; } cur.push(row); size += estimateTokens(row); });
  if (cur.length) parts.push(cur);
  const got = await Promise.all(parts.map(async (p) => validateMinutes(readJson(await ask(PROMPT(p.join('\n'), date))), lines.length)));
  const merged: Minutes = { title: got[0]?.title ?? '', summary: got.map((g) => g.summary).filter(Boolean).join(' '), decisions: [], actions: [], commitments: [], questions: [] };
  const seen = new Set<string>();
  const once = <T extends { text?: string; task?: string }>(xs: T[]) => xs.filter((x) => { const k = (x.text ?? x.task ?? '').toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  for (const g of got) { merged.decisions.push(...once(g.decisions)); merged.actions.push(...once(g.actions)); merged.commitments.push(...once(g.commitments)); merged.questions.push(...once(g.questions)); }
  return merged;
}

const span = (ls: number[]) => (ls.length ? (ls.length > 1 && ls[ls.length - 1] - ls[0] === ls.length - 1 ? `lines ${ls[0]}-${ls[ls.length - 1]}` : `line${ls.length > 1 ? 's' : ''} ${ls.join(', ')}`) : '');
export function minutesText(m: Minutes, file: string, owners: Map<string, string | null>): string {
  const bullets = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- none');
  return `Minutes of ${m.title || file} (from the transcript ${file}; every point names the lines it comes from, so you can check it)\n\n${m.summary}\n\n`
    + `Decisions\n${bullets(m.decisions.map((d) => `${d.text} (${span(d.lines)})`))}\n\n`
    + `Action items\n${bullets(m.actions.map((a) => `${a.task} · owner: ${owners.get(a.task) ?? (a.owner ? `${a.owner} (not matched to a person yet)` : 'nobody named')} · due: ${a.dueDate ?? (a.due ? `${a.due} (no full date)` : 'no date said')} (${span(a.lines)})`))}\n\n`
    + `Promises, prices and terms mentioned (each waits in the Inbox for a person)\n${bullets(m.commitments.map((c) => `${c.text} (${span(c.lines)})`))}\n\n`
    + `Left open\n${bullets(m.questions.map((q) => `${q.text} (${span(q.lines)})`))}`;
}

interface Doc { id: string; type: string; file_path: string; filename: string | null; received_at: Date | string }
export interface MinutesResult { minutes: Minutes; text: string; actions: string[] }

// Reads the stored transcript and turns it into minutes. Action items become records with the owner matched only when the name said fits exactly one
// person; promises and prices become memory proposals with the transcript lines as their source. Posting it and drafting a follow-up is the caller's job.
export async function minutesFromDocument(a: Actor, st: Storage, jev: Jev, ask: Ask, documentId: string, threadId: string | null, date = new Date()): Promise<MinutesResult> {
  const [doc] = await a.dal.find<Doc>('source_documents', { id: documentId });
  if (!doc) throw new Error('That file is not stored.');
  const lines = readTranscript(doc.filename ?? 'transcript.txt', await readFile(join(st.root, doc.file_path)));
  if (!lines.length) throw new Error('That file has no text to read.');
  const m = await minutesOf(lines, date.toISOString().slice(0, 10), ask);
  const people = await a.dal.find<{ id: string; name: string; status: string }>('profiles');
  const match = (said: string | null) => {
    if (!said) return null;
    const w = said.toLowerCase().trim(), hits = people.filter((p) => p.status === 'active' && (p.name.toLowerCase() === w || p.name.toLowerCase().split(/\s+/)[0] === w.split(/\s+/)[0]));
    return hits.length === 1 ? hits[0] : null;
  };
  const owners = new Map<string, string | null>();
  const ids: string[] = [];
  for (const x of m.actions) {
    const p = match(x.owner), id = randomUUID();
    owners.set(x.task, p?.name ?? null);
    await a.dal.insert('meeting_actions', { id, thread_id: threadId, document_id: documentId, task: x.task, owner_said: x.owner, owner_profile_id: p?.id ?? null, due_said: x.due, due_on: x.dueDate, source_lines: span(x.lines) });
    ids.push(id);
  }
  for (const c of m.commitments) {
    await addItem(a, jev, { type: 'observation', entityKey: `meeting:${documentId}`, field: c.kind, value: c.text, sourceReference: `source_document:${documentId}#${span(c.lines).replace(/\s+/g, '-')}`, author: 'agent:secretary' });
  }
  await appendAudit(a.dal, { actor: 'agent:secretary', action: 'meeting.minutes_made', entity: `source_document:${documentId}`, source: `source_document:${documentId}`, after: { decisions: m.decisions.length, actions: m.actions.length, commitments: m.commitments.length, questions: m.questions.length, calls: Math.max(1, Math.ceil(lines.length / 600)) } });
  return { minutes: m, text: minutesText(m, doc.filename ?? 'the transcript', owners), actions: ids };
}

// --- Action items ------------------------------------------------------------------------------------------------------------------------------------------
export interface ActionRow { id: string; thread_id: string | null; document_id: string; task: string; owner_said: string | null; owner_profile_id: string | null; due_said: string | null; due_on: Date | string | null; source_lines: string; status: 'open' | 'done'; created_at: Date | string }
// A date column comes back as a Date or as text; either way it is the day it says.
const dayOf = (v: Date | string | null | undefined) => (v ? (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10) : null);
export const openActions = async (a: Actor) => (await a.dal.find<ActionRow>('meeting_actions', { status: 'open' })).sort((x, y) => ((dayOf(x.due_on) ?? '9999') < (dayOf(y.due_on) ?? '9999') ? -1 : 1));
// A person says an item is done. The owner or an admin may; nothing else closes it.
export async function completeAction(a: Actor, id: string): Promise<void> {
  const [row] = await a.dal.find<ActionRow>('meeting_actions', { id });
  if (!row || row.status !== 'open') throw new Error('That action item is not open.');
  if (a.role !== 'admin' && row.owner_profile_id !== a.profileId) throw new Error('Only the person it belongs to, or an admin, can mark it done.');
  if (!(await a.dal.update('meeting_actions', { status: 'done', done_at: new Date().toISOString(), done_by: a.profileId }, { id, status: 'open' }))) throw new Error('That action item is not open.');
  await appendAudit(a.dal, { actor: a.profileId, action: 'meeting.action_done', entity: `meeting_action:${id}` });
}
// A person takes an item nobody owned. Anyone may take an unowned item; an admin may assign it to anyone.
export async function assignAction(a: Actor, id: string, profileId: string): Promise<void> {
  const [row] = await a.dal.find<ActionRow>('meeting_actions', { id });
  if (!row || row.status !== 'open') throw new Error('That action item is not open.');
  if (a.role !== 'admin' && (profileId !== a.profileId || row.owner_profile_id)) throw new Error('You can take an item nobody owns; an admin can give it to anyone.');
  if (!(await a.dal.find('profiles', { id: profileId })).length) throw new Error('That person is not in this organisation.');
  await a.dal.update('meeting_actions', { owner_profile_id: profileId }, { id });
  await appendAudit(a.dal, { actor: a.profileId, action: 'meeting.action_assigned', entity: `meeting_action:${id}`, after: { to: profileId } });
}

// --- The calendar: what is on today, and free time --------------------------------------------------------------------------------------------------
// Events come from the calendars the business connected (they are read into memory as events). Other people's calendars are not visible, and the
// platform says so. ponytail: times are shifted by one fixed offset (UTC_OFFSET_HOURS) and one working day for everyone; make both a setting per organisation.
export interface Event { id: string; title: string; start: Date; end: Date; allDay: boolean; ref: string }
const shift = (d: Date) => new Date(d.getTime() + UTC_OFFSET_HOURS * 3_600_000);
export const localDay = (d: Date) => shift(d).toISOString().slice(0, 10);
export const localTime = (d: Date) => shift(d).toISOString().slice(11, 16);

export async function events(a: Actor, from: Date, to: Date): Promise<Event[]> {
  const items = await listItems(a, { type: 'fact' }, 'all');
  const out: Event[] = [];
  for (const i of items) {
    if (!i.entity_key?.startsWith('event:') || i.status === 'rejected' || i.status === 'retired' || i.status === 'superseded') continue;
    const v = i.value as { title?: string; start?: string; end?: string } | null;
    if (!v?.start) continue;
    const allDay = /^\d{4}-\d\d-\d\d$/.test(v.start);
    const start = new Date(allDay ? `${v.start}T00:00:00Z` : /[zZ]|[+-]\d\d:?\d\d$/.test(v.start) ? v.start : `${v.start}Z`);
    const end = new Date(v.end ? (/^\d{4}-\d\d-\d\d$/.test(v.end) ? `${v.end}T00:00:00Z` : /[zZ]|[+-]\d\d:?\d\d$/.test(v.end) ? v.end : `${v.end}Z`) : start.getTime() + 3_600_000);
    if (Number.isNaN(start.getTime()) || end <= from || start >= to) continue;
    out.push({ id: i.id, title: v.title ?? '(no title)', start, end: Number.isNaN(end.getTime()) ? new Date(start.getTime() + 3_600_000) : end, allDay, ref: `memory_item:${i.id}` });
  }
  return out.sort((x, y) => +x.start - +y.start);
}

export interface Slot { start: Date; end: Date; label: string }
// Free stretches of at least `minutes` inside working hours (Monday to Friday) between two moments, away from every event. Proposals only.
export async function findSlots(a: Actor, o: { minutes: number; from?: Date; days?: number; limit?: number }): Promise<{ slots: Slot[]; considered: Event[] }> {
  const minutes = Math.min(Math.max(Math.round(o.minutes), 15), 480), from = o.from ?? new Date(), days = Math.min(o.days ?? 7, 30), limit = o.limit ?? 5;
  const to = new Date(from.getTime() + (days + 1) * 86_400_000);
  const busy = (await events(a, from, to)).filter((e) => !e.allDay);
  const slots: Slot[] = [];
  for (let d = 0; d <= days && slots.length < limit; d++) {
    const day = new Date(Date.UTC(shift(from).getUTCFullYear(), shift(from).getUTCMonth(), shift(from).getUTCDate() + d));
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    const open = new Date(day.getTime() + WORKDAY_START_HOUR * 3_600_000 - UTC_OFFSET_HOURS * 3_600_000), close = new Date(day.getTime() + WORKDAY_END_HOUR * 3_600_000 - UTC_OFFSET_HOURS * 3_600_000);
    let t = new Date(Math.max(open.getTime(), from.getTime()));
    t = new Date(Math.ceil(t.getTime() / 900_000) * 900_000); // on the quarter hour
    while (t.getTime() + minutes * 60_000 <= close.getTime() && slots.length < limit) {
      const end = new Date(t.getTime() + minutes * 60_000), clash = busy.find((e) => e.start < end && e.end > t);
      if (clash) { t = new Date(Math.ceil(clash.end.getTime() / 900_000) * 900_000); continue; }
      slots.push({ start: t, end, label: `${localDay(t)} ${localTime(t)} to ${localTime(end)}` });
      t = end; // the next one starts where this one ends
    }
  }
  return { slots, considered: busy };
}

// What is on today and what is due, from records only, no model. Per person: their own action items; admins also see the unowned ones.
export interface Today { date: string; events: { title: string; at: string; ref: string }[]; due: { id: string; task: string; due: string; overdue: boolean }[]; deadlines: { id: string; title: string; due: string; n: number; late: boolean }[]; unowned: number; connected: boolean }

// Deadlines (accounting helper): the open ones that are late or due within a week, soonest first. Only for admins, and only when accounting is switched on. Counted from the list, nothing estimated.
export async function deadlinesFor(a: Actor, now = new Date(), within = 7): Promise<Today['deadlines']> {
  if (a.role !== 'admin' || !(await isEnabled(a.dal, 'accounting'))) return [];
  const today = now.toISOString().slice(0, 10), until = new Date(now.getTime() + within * 86_400_000).toISOString().slice(0, 10);
  return (await a.dal.find<{ id: string; title: string; due_on: Date | string }>('deadlines', { status: 'open' }))
    .map((d) => ({ id: d.id, title: d.title, due: typeof d.due_on === 'string' ? d.due_on.slice(0, 10) : d.due_on.toISOString().slice(0, 10) }))
    .filter((d) => d.due <= until).sort((x, y) => x.due.localeCompare(y.due) || x.title.localeCompare(y.title))
    .map((d) => ({ ...d, n: Math.round((Date.parse(`${d.due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000), late: d.due < today }));
}
export async function dailyBrief(a: Actor, now = new Date()): Promise<Today> {
  const date = localDay(now);
  const dayStart = new Date(`${date}T00:00:00Z`).getTime() - UTC_OFFSET_HOURS * 3_600_000;
  const todays = (await events(a, new Date(dayStart), new Date(dayStart + 86_400_000))).map((e) => ({ title: e.title, at: e.allDay ? 'all day' : `${localTime(e.start)}-${localTime(e.end)}`, ref: e.ref }));
  const open = await openActions(a);
  const soon = localDay(new Date(now.getTime() + 3 * 86_400_000));
  const mine = open.filter((x) => x.owner_profile_id === a.profileId && dayOf(x.due_on) && dayOf(x.due_on)! <= soon);
  const accounts = (await a.dal.find<{ status: string; provider: string }>('integration_connections')).some((c) => (c.provider === 'google_workspace' || c.provider === 'microsoft_365') && c.status === 'connected');
  return {
    date, events: todays,
    due: mine.map((x) => ({ id: x.id, task: x.task, due: dayOf(x.due_on)!, overdue: dayOf(x.due_on)! < date })), deadlines: await deadlinesFor(a, now),
    unowned: a.role === 'admin' ? open.filter((x) => !x.owner_profile_id).length : 0, connected: accounts,
  };
}
