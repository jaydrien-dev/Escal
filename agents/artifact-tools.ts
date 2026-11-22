import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { BadSource, getArtifact, listArtifacts, makeDiagram, makeDocument, type Made } from '../artifacts/artifacts.ts';
import { DIAGRAM_FORMATS, DOCUMENT_FORMATS } from '../artifacts/render.ts';
import type { Storage } from '../extraction/extract.ts';
import { AGENT_NAME, type Agent } from './capabilities.ts';
import type { ChatTool, ToolCtx } from './chattools.ts';
import type { ToolSpec } from './llm.ts';
import type { Ctx, Tool } from './team.ts';

// Every helper can make diagrams and documents, look at what has been made, and read an earlier one to use it in a later job (founder, 16 Nov 2026). They only produce files: nothing is sent or changed
// by making one. Each gets a code (ART-2026-0001) that can be cited in a report and placed in a document; the chat it was made for is told, with a link. One implementation, two doors: a helper's job
// (a Ctx) and a helper answering in a chat (a ToolCtx). A helper may say it made something only if the tool gave back its code.
const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
interface Env { a: Actor; st: Storage; threadId: string | null; taskId: string | null; agent: string; seen: Set<string>; announce: boolean }
const jobEnv = (c: Ctx): Env => ({ a: c.a, st: c.deps.st, threadId: c.task.thread_id, taskId: c.task.id, agent: c.task.agent, seen: c.seen, announce: true });
// In a chat the reply itself carries the link, so nothing extra is posted.
const chatEnv = (c: ToolCtx): Env => { if (!c.st) throw new Error('Files cannot be made here: there is no place to keep them.'); return { a: c.a, st: c.st, threadId: c.threadId ?? null, taskId: null, agent: c.agent ?? 'admin', seen: c.seen, announce: false }; };
const when = (d: Date | string) => new Date(d).toISOString().slice(0, 10);
const by = (e: Env) => `agent:${e.agent}`;

async function done(e: Env, kind: string, m: Made): Promise<string> {
  e.seen.add(`artifact:${m.id}`);
  const label = m.code ? `${m.code} · ${m.title}` : m.title;
  if (e.announce && e.threadId) await e.a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content: `I made a ${kind}: [${label}](/artifacts/${m.id}) (${m.files.join(', ') || 'source only'}).${m.note ? ` ${m.note}` : ''}`, agent: e.agent, thread_id: e.threadId });
  return `Made the ${kind} ${m.code ?? ''} "${m.title}" as ${m.files.join(', ') || 'its source only'}. Link for the person: [${label}](/artifacts/${m.id}) [artifact:${m.id}]${m.note ? ` Note: ${m.note}` : ''}${kind === 'diagram' && m.code ? ` To place it in a document, write ![what it shows](artifact:${m.code}) in the Markdown.` : ''}`;
}
const fail = (x: unknown) => { if (x instanceof BadSource) return `Error: ${x.message} Fix the Mermaid and call make_diagram again.`; if (x instanceof AccountError) return `Error: ${x.message}`; throw x; };

const DIAGRAM: ToolSpec = {
  name: 'make_diagram',
  description: 'Draw a diagram and save it as an artifact with a code. Write it as Mermaid: flowchart LR/TD (steps, processes, decisions), sequenceDiagram (who does what when), gantt (plans and dates), erDiagram (how records relate), classDiagram, stateDiagram-v2 (stages), mindmap, timeline, pie, quadrantChart. Keep labels short and plain; put a label in double quotes if it has brackets or punctuation. A flow with more than five or six steps in a row should be top-down (flowchart TD), so it fits a page when it is placed in a document. It is drawn in the app\'s own colours. Formats: png and jpeg (pictures), svg, pdf, docx (Word), md and mmd (text); default png, svg and pdf. Use this whenever a person asks for a diagram or chart: never describe one in text or say you made one unless this tool returned its code.',
  parameters: { type: 'object', properties: { title: { type: 'string' }, mermaid: { type: 'string', description: 'the diagram as Mermaid text' }, formats: { type: 'array', items: { type: 'string', enum: [...DIAGRAM_FORMATS] } }, summary: { type: 'string', description: 'one sentence on what it shows' } }, required: ['title', 'mermaid'] },
};
const DOCUMENT: ToolSpec = {
  name: 'make_document',
  description: 'Write a document and save it as an artifact with a code. Write it as Markdown (headings, paragraphs, lists, tables, quotes). Place an earlier diagram with ![what it shows](artifact:ART-2026-0001). Formats: docx (Word), pdf, md, html, txt; default docx, pdf and md. Raw HTML is shown as text, never run. Never say you made a document unless this tool returned its code.',
  parameters: { type: 'object', properties: { title: { type: 'string' }, markdown: { type: 'string' }, formats: { type: 'array', items: { type: 'string', enum: [...DOCUMENT_FORMATS] } }, summary: { type: 'string' } }, required: ['title', 'markdown'] },
};
const LIST: ToolSpec = { name: 'list_artifacts', description: 'List the diagrams and documents that have been made, newest first, optionally only those whose title contains some words. Each has a [ref] and a code you can use with read_artifact or place in a document.', parameters: { type: 'object', properties: { text: { type: 'string' } } } };
const READ: ToolSpec = { name: 'read_artifact', description: 'Read an earlier artifact by its code (such as ART-2026-0001): its title, what it shows, and its source (the Mermaid of a diagram or the Markdown of a document). Use it to build on earlier work or to refer to it.', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } };

async function runDiagram(args: Record<string, unknown>, e: Env) {
  try { return await done(e, 'diagram', await makeDiagram(e.a, e.st, { madeBy: by(e), threadId: e.threadId, taskId: e.taskId, title: str(args.title, 120), mermaid: str(args.mermaid, 60_000), formats: args.formats, summary: str(args.summary, 300) })); } catch (x) { return fail(x); }
}
async function runDocument(args: Record<string, unknown>, e: Env) {
  try { return await done(e, 'document', await makeDocument(e.a, e.st, { madeBy: by(e), threadId: e.threadId, taskId: e.taskId, title: str(args.title, 120), markdown: str(args.markdown, 60_000), formats: args.formats, summary: str(args.summary, 300) })); } catch (x) { return fail(x); }
}
async function runList(args: Record<string, unknown>, e: Env) {
  const q = str(args.text).toLowerCase(), codes = new Map((await e.a.dal.find<{ code: string; ref: string }>('filing_codes', { kind: 'artifact' })).map((x) => [x.ref, x.code]));
  const rows = (await listArtifacts(e.a)).filter((x) => !q || x.title.toLowerCase().includes(q) || (x.summary ?? '').toLowerCase().includes(q)).slice(0, 30);
  for (const x of rows) e.seen.add(`artifact:${x.id}`);
  return rows.map((x) => `[artifact:${x.id}] ${codes.get(`artifact:${x.id}`) ?? ''} ${x.kind} "${x.title}" (${x.files.map((f) => f.format).join(', ')}) by ${x.made_by.startsWith('agent:') ? AGENT_NAME[x.made_by.slice(6) as Agent] ?? x.made_by : 'a person'}, ${when(x.created_at)}${x.summary ? `: ${x.summary}` : ''}`).join('\n') || 'Nothing has been made yet.';
}
async function runRead(args: Record<string, unknown>, e: Env) {
  const x = await getArtifact(e.a, str(args.code, 60));
  if (!x) throw new Error('No artifact has that code. Use list_artifacts to see them.');
  e.seen.add(`artifact:${x.id}`);
  return `[artifact:${x.id}] ${x.code ?? ''} ${x.kind} "${x.title}" (${x.files.map((f) => f.format).join(', ')}), made ${when(x.created_at)}${x.summary ? `. It shows: ${x.summary}` : ''}\nSource (${x.source_lang}):\n${x.source.slice(0, 8000)}${x.source.length > 8000 ? '\n(cut: it is longer)' : ''}`;
}

// A helper's job.
export const makeDiagramTool: Tool = { spec: DIAGRAM, run: (args, c) => runDiagram(args, jobEnv(c)) };
export const makeDocumentTool: Tool = { spec: DOCUMENT, run: (args, c) => runDocument(args, jobEnv(c)) };
export const listArtifactsTool: Tool = { spec: LIST, run: (args, c) => runList(args, jobEnv(c)) };
export const readArtifactTool: Tool = { spec: READ, run: (args, c) => runRead(args, jobEnv(c)) };
// A helper answering in a chat.
export const CHAT_ARTIFACT_TOOLS: ChatTool[] = [
  { spec: DIAGRAM, run: (args, c) => runDiagram(args, chatEnv(c)) }, { spec: DOCUMENT, run: (args, c) => runDocument(args, chatEnv(c)) },
  { spec: LIST, run: (args, c) => runList(args, chatEnv(c)) }, { spec: READ, run: (args, c) => runRead(args, chatEnv(c)) },
];
