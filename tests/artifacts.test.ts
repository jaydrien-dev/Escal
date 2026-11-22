import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from 'vitest';
import type { Brain, ChatMsg, ModelTurn } from '../agents/llm.ts';
import { runTask, startTask, type TeamDeps } from '../agents/team.ts';
import { artifactFile, getArtifact, listArtifacts, makeDiagram, makeDocument } from '../artifacts/artifacts.ts';
import { BadSource } from '../artifacts/render.ts';
import { createClient } from '../chat/clients.ts';
import { findBrowser } from '../evals/portal/browser.ts';
import type { Jev } from '../decisions/jev.ts';
import { allowPrivacy, appDb, disciplined, org } from './helpers.ts';

// What the helpers make is kept with its source and files, gets its own code, can be found and read again by a later job, and is private to the business that made it.
const jev: Jev = allowPrivacy({ threshold: 0.7, client: { async call() { return { model: 'jev-test-1', answers: {} }; } } });
const st = () => ({ root: mkdtempSync(join(tmpdir(), 'escal-art-')) });
const FLOW = 'flowchart LR\n  A[Quote asked] --> B[Preview made] --> C((Person presses Do it))';
const call = (name: string, args: object): ModelTurn => ({ content: '', toolCalls: [{ id: `c-${name}-${Math.random().toString(36).slice(2, 7)}`, name, args: args as Record<string, unknown> }] });

test.skipIf(!findBrowser())('a diagram is kept with its source, its files and a code; a document can place it; a wrong diagram stores nothing', async () => {
  const a = (await org(await appDb())).actor, storage = st();
  const d = await makeDiagram(a, storage, { madeBy: 'agent:admin', title: 'How a quote goes', mermaid: FLOW, formats: ['png', 'svg', 'pdf', 'md'], summary: 'The steps of a quote.' });
  expect(d.code).toMatch(/^ART-\d{4}-0001$/);
  expect(d.files.sort()).toEqual(['md', 'pdf', 'png', 'svg']);
  const x = (await getArtifact(a, d.code!))!;
  expect(x).toMatchObject({ kind: 'diagram', title: 'How a quote goes', source_lang: 'mermaid', made_by: 'agent:admin' });
  expect(x.source).toContain('Quote asked');
  expect((await artifactFile(a, storage, x.id, 'png'))!.bytes.subarray(1, 4).toString()).toBe('PNG');
  expect((await artifactFile(a, storage, x.id, 'png'))!.type).toBe('image/png');
  expect(await artifactFile(a, storage, x.id, 'docx')).toBeUndefined(); // only the formats it was made in
  expect((await a.dal.find('audit_log', { action: 'artifact.made' })).length).toBe(1);

  const doc = await makeDocument(a, storage, { madeBy: 'agent:sales', title: 'Quote guide', markdown: `# Quote guide\n\nHow it goes:\n\n![the steps](artifact:${d.code})\n`, formats: ['docx', 'md'] });
  const word = unzipSync(new Uint8Array((await artifactFile(a, storage, doc.id, 'docx'))!.bytes));
  expect(Object.keys(word).some((n) => n.startsWith('word/media/'))).toBe(true); // the diagram it named is inside
  expect(strFromU8(word['word/document.xml'])).toContain('Quote guide');

  await expect(makeDiagram(a, storage, { madeBy: 'agent:admin', title: 'Broken', mermaid: 'flowchart LR\n A -->', formats: ['png'] })).rejects.toThrow(BadSource);
  expect((await listArtifacts(a)).map((r) => r.title).sort()).toEqual(['How a quote goes', 'Quote guide']); // nothing was stored for the broken one
});

test('text forms never need a browser, and one business cannot see another business\'s artifacts', async () => {
  const one = (await org(await appDb())).actor, two = (await org(await appDb())).actor, storage = st();
  const m = await makeDiagram(one, storage, { madeBy: 'agent:research', title: 'Source only', mermaid: FLOW, formats: ['md', 'mmd'] });
  expect(m.files.sort()).toEqual(['md', 'mmd']);
  expect(m.note).toBeNull();
  expect((await listArtifacts(two)).length).toBe(0);
  expect(await getArtifact(two, m.id)).toBeUndefined();
  expect(await artifactFile(two, storage, m.id, 'md')).toBeUndefined();
});

test.skipIf(!findBrowser())('every helper can make and read artifacts through the runner: the chat is told with a link, the report may cite it, and a later job can read it', async () => {
  const a = (await org(await appDb())).actor, storage = st();
  const c = await createClient(a, 'Acme', { email: 'acme@client.example.test' });
  const raw = (who: string): Brain => async (req: { messages: ChatMsg[] }) => {
    const turn = req.messages.filter((m) => m.role === 'assistant').length;
    const tool = (n: number) => String(JSON.stringify(req.messages.filter((m) => m.role === 'tool')[n] ?? ''));
    if (who === 'make') {
      if (turn === 0) return call('make_diagram', { title: 'Intake', mermaid: 'flowchart LR\n  A[Mail] --> B[Chat]', formats: ['png'] });
      const ref = /\[artifact:([0-9a-f-]{36})\]/.exec(tool(1))?.[1] ?? '';
      return call('report', { summary: 'Drew the intake.', evidence: [{ ref: `artifact:${ref}`, note: 'the diagram I made' }] });
    }
    if (who === 'bad') return turn === 0 ? call('make_diagram', { title: 'Oops', mermaid: 'flowchart LR\n  A -->' }) : call('report', { summary: 'Could not draw it.' });
    return turn === 0 ? call('read_artifact', { code: 'ART-2026-0001' }) : call('report', { summary: 'Read it.' });
  };
  const deps = (who: string): TeamDeps => ({ brain: async (req) => disciplined(await raw(who)(req), req.messages), st: storage, jev });
  const made = await runTask(a, deps('make'), await startTask(a, 'marketing', 'Draw the intake', { threadId: c.threadId }));
  expect(made.status).toBe('done');
  expect(made.result!.evidence[0].ref).toMatch(/^artifact:/); // the platform accepted a source the tool showed it
  const said = (await a.dal.find<{ agent: string | null; content: string }>('chat_messages', { thread_id: c.threadId })).filter((m) => m.agent === 'marketing');
  expect(said[0].content).toMatch(/I made a diagram: \[ART-\d{4}-0001 · Intake\]\(\/artifacts\/[0-9a-f-]{36}\)/);
  const bad = await runTask(a, deps('bad'), await startTask(a, 'secretary', 'Draw something broken'));
  expect((await a.dal.find<{ transcript: { role: string; content: string }[] }>('agent_tasks', { id: bad.id }))[0].transcript.some((m) => m.role === 'tool' && /not valid Mermaid/.test(m.content))).toBe(true); // told why, so it can fix it
  const later = await runTask(a, deps('read'), await startTask(a, 'sales', 'Use the intake diagram'));
  const seen = (await a.dal.find<{ transcript: { role: string; content: string }[] }>('agent_tasks', { id: later.id }))[0].transcript.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
  expect(seen).toContain('A[Mail] --> B[Chat]'); // a later job read the earlier one's source
});
