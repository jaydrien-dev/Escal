import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor } from '../accounts/accounts.ts';
import { draftClientMessage } from '../agents/sales.ts';
import { writeChecked, checkLine } from '../agents/checks.ts';
import { isTranscript, minutesFromDocument, readTranscript, type Ask } from '../agents/secretary.ts';
import type { Writer } from '../agents/writer.ts';
import { appendAudit } from '../audit/audit.ts';
import type { Jev } from '../decisions/jev.ts';
import type { Storage } from '../extraction/extract.ts';

// A transcript uploaded in a session chat (founder, 11 Nov 2026: uploads first; Zoom, Meet and Teams connections later). Jev decides whether the file is
// a meeting transcript. If it is, the price reader is skipped (a transcript has no price list to read), the Secretary writes the minutes into the same
// chat, and in a client's session a follow-up email is drafted for "Do it". Unsure or down, the file is treated like any other upload.
export interface MeetingDeps { jev: Jev; ask?: Ask; writer?: Writer; st: Storage }

const post = (a: Actor, threadId: string, content: string, approvalId?: string) =>
  a.dal.insert('chat_messages', { id: randomUUID(), role: 'agent', author: null, content, agent: 'secretary', thread_id: threadId, approval_id: approvalId ?? null });

const FOLLOW_UP = 'Write a short, friendly follow-up email to a client after a meeting. Thank them, say in a few lines what was agreed and what happens next, using only the minutes below. '
  + 'Give a date only if the minutes give one. Promise nothing that is not in the minutes, and leave out anything that is only for the team (costs, margins, internal notes). Output only the email body: no subject line, no headings, no formatting marks, no notes to the reader, no placeholder for a name; end with "Kind regards".';

export async function handleUpload(a: Actor, d: MeetingDeps, threadId: string, upload: { documentId: string }, now = new Date()): Promise<{ handled: boolean; finished?: Promise<void> }> {
  if (!d.ask) return { handled: false };
  const [doc] = await a.dal.find<{ id: string; type: string; file_path: string; filename: string | null }>('source_documents', { id: upload.documentId });
  if (!doc || (doc.type !== 'text' && doc.type !== 'opaque')) return { handled: false };
  let lines: string[];
  try { lines = readTranscript(doc.filename ?? 'file.txt', await readFile(join(d.st.root, doc.file_path))); } catch { return { handled: false }; }
  if (lines.length < 5 || !(await isTranscript(a, d.jev, doc.filename ?? 'file', lines))) return { handled: false };
  await a.dal.update('source_documents', { processing: 'extracted', extracted_content: { kind: 'meeting_transcript' } }, { id: doc.id });
  await post(a, threadId, `That looks like a meeting transcript (${doc.filename}). I am writing the minutes. They will appear here, with the lines each point comes from.`);
  const finished = (async () => {
    try {
      const r = await minutesFromDocument(a, d.st, d.jev, d.ask!, doc.id, threadId, now);
      await post(a, threadId, r.text);
      const th = (await a.dal.find<{ client_id: string | null }>('chat_threads', { id: threadId }))[0];
      const client = th?.client_id ? (await a.dal.find<{ id: string; name: string; email: string | null }>('counterparties', { id: th.client_id }))[0] : undefined;
      if (client && d.writer && r.minutes.summary) {
        const got = await writeChecked(d.writer, `${FOLLOW_UP} It starts with a greeting to ${client.name}.`, r.text);
        const card = await draftClientMessage(a, { clientId: client.id, kind: 'meeting', quoteId: '', text: got.text, note: checkLine(got.issues) || undefined });
        await appendAudit(a.dal, { actor: 'agent:secretary', action: 'meeting.followup_drafted', entity: `counterparty:${client.id}`, source: `source_document:${doc.id}`, after: { approval: card.approvalId, calls: got.calls, unchecked: got.issues.length } });
        await post(a, threadId, `A follow-up to ${client.name}, not done yet:\n\n${got.text}\n\n${got.issues.length ? `${checkLine(got.issues)}\n\n` : ''}"Do it" approves this text; sending still needs the sending switch and an address on record.`, card.approvalId);
      }
    } catch (e) {
      await post(a, threadId, `I could not write the minutes: ${e instanceof Error ? e.message : 'something went wrong'}. The file is stored; nothing else was changed.`);
    }
  })();
  return { handled: true, finished };
}
