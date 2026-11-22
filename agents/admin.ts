import { randomUUID } from 'node:crypto';
import { AccountError, type Actor } from '../accounts/accounts.ts';
import { decide, type Jev } from '../decisions/jev.ts';
import type { Extraction } from '../extraction/extract.ts';
import { listItems } from '../memory/memory.ts';
import { emit, gate, NONE } from './core.ts';
import { hiddenByPrivacy } from '../memory/privacy.ts';

// Admin (spec 6): document checks, filing proposals, internal reminders, deadline tracking.
// Nothing here goes outside the organisation. Reminders are internal and need no approval.

// Is everything extracted from this document sourced and scored? Read only.
export async function checkDocument(a: Actor, documentId: string) {
  await gate(a, 'admin');
  const [doc] = await a.dal.find<{ filename: string | null; extracted_content: Extraction | null }>('source_documents', { id: documentId });
  if (!doc) throw new AccountError('no such document');
  const ex = doc.extracted_content;
  const problems: string[] = [];
  if (!ex) problems.push('Nothing has been read from this document yet.');
  else if (ex.status !== 'extracted') problems.push(`The document could not be read${ex.reason ? `: ${ex.reason}` : '.'}`);
  else {
    if (!ex.records.length) problems.push('No records were found in the document.');
    ex.records.forEach((r, i) => {
      for (const [name, f] of Object.entries(r.fields)) {
        if (!f.source?.location) problems.push(`Record ${i + 1}: "${name}" has no source.`);
        else if (f.confidence === 'pending') problems.push(`Record ${i + 1}: "${name}" has not been checked yet.`);
        else if (typeof f.confidence === 'object' && f.confidence.score < 0.5) problems.push(`Record ${i + 1}: "${name}" is doubtful (${f.confidence.reason}).`);
      }
    });
    if (ex.rejected.length) problems.push(`${ex.rejected.length} value(s) were left out because they could not be traced to the document.`);
  }
  const out = await emit(a, 'admin', { kind: 'document_check', v: NONE, content: { document_id: documentId, ok: problems.length === 0, problems } });
  return { ok: problems.length === 0, problems, outputId: out.id };
}

// Proposes a folder for a document. Jev picks from the folders the caller names; if Jev cannot decide,
// the card says so and a person picks. Filing itself is a record change, so it waits for approval.
export async function proposeFiling(a: Actor, jev: Jev, documentId: string, folders: Record<string, string>) {
  await gate(a, 'admin');
  const [doc] = await a.dal.find<{ filename: string | null; type: string }>('source_documents', { id: documentId });
  if (!doc) throw new AccountError('no such document');
  if (!Object.keys(folders).length) throw new AccountError('name at least one folder');
  const d = await decide(a, jev, 'routing', { type: 'choice', instructions: 'Which folder should this document be filed in?', criteria: folders },
    { document_type: doc.type, filename: doc.filename });
  const folder = d.ok ? d.label : null;
  const name = doc.filename ?? 'this document';
  const out = await emit(a, 'admin', {
    kind: 'filing_proposal', v: NONE, content: { document_id: documentId, folder, reason: d.ok ? null : d.reason },
    card: {
      step: 'file_document',
      change: folder ? `File ${name} in "${folder}".` : `Where should ${name} be filed? ${d.ok ? '' : d.reason}`,
      before: null, after: folder,
      source: { type: 'document', ref: `source_document:${documentId}`, link: `/sources/${documentId}` },
      confidence: { score: d.ok ? d.confidence : (d.confidence ?? 'pending'), reason: d.ok ? 'Chosen by Jev.' : d.reason },
      suggested_action: folder ? 'approve' : 'edit',
    },
  });
  return { folder, approvalId: out.approvalId!, outputId: out.id };
}

// An internal reminder for the organisation's own people. No approval needed; nothing is sent outside.
export async function addReminder(a: Actor, r: { text: string; due: string; sourceRef: string }, key: string = randomUUID()) {
  await gate(a, 'admin');
  if (!r.text.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(r.due) || !r.sourceRef.trim()) throw new AccountError('a reminder needs text, a due date (YYYY-MM-DD) and a source');
  const have = (await a.dal.find<{ id: string; content: { key: string } }>('agent_outputs', { agent: 'admin', kind: 'reminder' })).find((x) => x.content.key === key);
  if (have) return { outputId: have.id, created: false };
  const out = await emit(a, 'admin', { kind: 'reminder', v: NONE, content: { key, text: r.text, due: r.due, source: r.sourceRef, internal: true } });
  return { outputId: out.id, created: true };
}

// Looks for prices and current memory facts whose end date falls within the window and makes one reminder
// for each (once). Restricted facts are skipped: reminders are seen by every member.
export async function trackDeadlines(a: Actor, withinDays: number, now = new Date()) {
  await gate(a, 'admin');
  const limit = new Date(now.getTime() + withinDays * 86400000).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const made: string[] = [];
  for (const i of await listItems(a, { type: 'fact', status: 'current' })) {
    const due = i.valid_to ? new Date(i.valid_to).toISOString().slice(0, 10) : null;
    if (!due || due > limit || hiddenByPrivacy(i)) continue;
    const r = await addReminder(a, {
      text: `${i.field} of ${i.entity_key} ${due < today ? 'ended' : 'ends'} on ${due}.`, due, sourceRef: `memory_item:${i.id}`,
    }, `deadline:${i.id}`);
    if (r.created) made.push(r.outputId);
  }
  for (const p of await a.dal.find<{ id: string; item: string; valid_to: Date | string | null }>('prices')) {
    const due = p.valid_to ? new Date(p.valid_to).toISOString().slice(0, 10) : null;
    if (!due || due > limit) continue;
    const r = await addReminder(a, { text: `The price for ${p.item} ${due < today ? 'ended' : 'ends'} on ${due}.`, due, sourceRef: `price:${p.id}` }, `deadline:${p.id}`);
    if (r.created) made.push(r.outputId);
  }
  return made;
}
