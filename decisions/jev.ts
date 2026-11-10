import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extractText, getDocumentProxy } from 'unpdf';
import type { Actor } from '../accounts/accounts.ts';
import { createApproval } from '../approvals/approvals.ts';
import { appendAudit } from '../audit/audit.ts';
import { sourceOf, type Extraction, type Storage } from '../extraction/extract.ts';
import type { RouteResult, Router } from '../ingestion/pipeline.ts';

// The only place a typed decision is made (spec 4 principle 8, D8, D9). Every call goes through
// `decide`. There is no fallback: if Jev cannot answer, a person decides. Nothing in this file may
// call a language model.

export const JEV_CONFIG = {
  // Founder, 2 Nov 2026: below 0.70 a decision goes to a person. One value for every decision kind for now;
  // to be revisited with the calibration report (Session 10). Null means not set: nothing is decided.
  confidenceThreshold: 0.7 as number | null,
  timeoutMs: 10_000,
  model: process.env.JEV_MODEL ?? 'jev-latest', // alias; the answering model is stored with each call
  baseUrl: process.env.JEV_BASE_URL ?? 'https://api.typesafe.ai', // portability guard: an on-prem Jev would be set here
};
export const SDK_VERSION = 'rest/v1/systemone (docs.typesafe.ai/api, read 2026-11-02; JS SDK @typesafe-ai/sdk 0.7.0 not used)';

export type JevQuestion =
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'noul'; instructions: string };
export interface JevResponse { model: string; answers: Record<string, Record<string, unknown>> }
export interface JevClient { call(state: unknown, questions: Record<string, JevQuestion>): Promise<JevResponse> }
export interface Jev { client: JevClient; threshold: number | null }

export function restClient(apiKey = process.env.TYPESAFE_API_KEY, c = JEV_CONFIG): JevClient {
  return {
    async call(state, questions) {
      if (!apiKey) throw new Error('TYPESAFE_API_KEY is not set');
      const res = await fetch(`${c.baseUrl}/v1/systemone`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: c.model, state, questions }),
        signal: AbortSignal.timeout(c.timeoutMs),
      });
      if (!res.ok) throw new Error(`Jev returned ${res.status}`);
      return (await res.json()) as JevResponse;
    },
  };
}
export const defaultJev = (): Jev => ({ client: restClient(), threshold: JEV_CONFIG.confidenceThreshold });

export type Kind = 'routing' | 'risk_tier' | 'confidence' | 'classification';
export type Decision =
  | { ok: true; label: string; confidence: number; predictionId: string }
  | { ok: false; reason: string; unavailable?: boolean; predictionId?: string; confidence?: number; label?: string };

// One typed decision. For a choice, confidence is Jev's confidence in the chosen option; for a
// yes/no it is the probability of yes. The state is whatever the caller passes, so callers keep it
// minimal; it is logged as given. Every outcome is audited, including outages.
// `logState`: what the audit trail and Jev's record keep instead of the state, for when the state must not be kept (privacy screening).
export async function decide(a: Actor, jev: Jev, kind: Kind, q: JevQuestion, state: unknown, logState: unknown = state): Promise<Decision> {
  const audit = (action: string, after: Record<string, unknown>, model = JEV_CONFIG.model) =>
    appendAudit(a.dal, { actor: 'system', action, entity: `jev:${kind}`, after: { question: q.instructions, state: logState, ...after }, model_version: `${model} / ${SDK_VERSION}` });
  const { threshold } = jev;
  if (threshold === null) {
    const reason = 'The confidence threshold is not set, so a person decides.';
    await audit('jev.not_configured', { reason });
    return { ok: false, reason };
  }
  let model: string, answer: Record<string, unknown>, label: string, confidence: number;
  try {
    const r = await jev.client.call(state, { q });
    model = r.model; answer = r.answers?.q;
    if (q.type === 'choice') {
      label = answer.choice as string; confidence = answer.confidence as number;
      if (!(label in q.criteria)) throw new Error('answer is not one of the options');
    } else {
      confidence = answer.noul as number; label = confidence >= 0.5 ? 'yes' : 'no';
    }
    if (typeof confidence !== 'number' || !(confidence >= 0 && confidence <= 1)) throw new Error('answer has no valid confidence');
  } catch (e) {
    const reason = `Jev is unavailable (${e instanceof Error ? e.message : String(e)}), so a person decides.`;
    await audit('jev.unavailable', { reason });
    return { ok: false, reason, unavailable: true };
  }
  const predictionId = randomUUID();
  await a.dal.insert('jev_predictions', { id: predictionId, kind, question: q.instructions, state: logState, label, confidence, answer, model, sdk_version: SDK_VERSION });
  const low = confidence < threshold;
  await audit(low ? 'jev.low_confidence' : 'jev.decision', { answer, label, confidence, threshold, predictionId }, model);
  if (low) return { ok: false, reason: `Jev was not sure enough (${confidence.toFixed(2)} for "${label}", needs ${threshold}), so a person decides.`, predictionId, confidence, label };
  return { ok: true, label, confidence, predictionId };
}

// When Jev cannot decide (outage, not sure enough), a person decides through an approval card, not a
// side channel. The card shows why, and Jev's best guess when it had one. Nothing proceeds until it is decided.
async function needsPersonCard(
  a: Actor, workflowId: string, step: string, stepType: 'route' | 'extract', d: Extract<Decision, { ok: false }>,
  c: { change: string; before: unknown; source: { type: string; ref: string; link: string } },
): Promise<string> {
  return createApproval(a.dal, {
    workflowId, step, stepType, createdBy: 'system:jev',
    proposal: {
      change: `${c.change} ${d.reason}`, before: c.before, after: d.label ?? null, source: c.source,
      confidence: { score: d.confidence ?? 'pending', reason: d.reason }, suggested_action: 'edit',
    },
  });
}

// --- Routing -------------------------------------------------------------------------------

export const ROUTE_LABELS: Record<string, string> = {
  order_confirmation: 'A supplier confirming an order that was placed',
  enquiry: 'A question or request from a client or supplier',
  document: 'A document sent for filing or its prices, with no request in it',
  other: 'Anything else',
};
const EXCERPT = 1500;

// State sent to Jev for routing: document type, file name, attachment count, and the first
// 1500 characters of text (if the type has text). Nothing else.
// With a workflowId, an item Jev cannot route becomes an approval card for a person.
export function jevRouter(a: Actor, st: Storage, jev: Jev, extraLabels: Record<string, string> = {}, workflowId?: string): Router {
  return async (item): Promise<RouteResult> => {
    const [doc] = await a.dal.find<{ type: string; file_path: string }>('source_documents', { id: item.documentId });
    const { text } = sourceOf(doc, await readFile(join(st.root, doc.file_path)));
    const d = await decide(a, jev, 'routing', {
      type: 'choice', instructions: 'What kind of incoming item is this?', criteria: { ...ROUTE_LABELS, ...extraLabels },
    }, { document_type: item.type, filename: item.filename, attachments: item.attachmentIds.length, text: text?.slice(0, EXCERPT) });
    if (d.ok) return { routed: true, label: d.label, confidence: d.confidence };
    if (workflowId) {
      await needsPersonCard(a, workflowId, 'route_item', 'route', d, {
        change: `Where should ${item.filename} go?`, before: null,
        source: { type: 'document', ref: `source_document:${item.documentId}`, link: `/sources/${item.documentId}` },
      });
    }
    return { routed: false, reason: d.reason };
  };
}

// --- Memory risk tier (used by Session 5) ----------------------------------------------------

export const RISK_TIERS: Record<string, string> = {
  money: 'A price, cost, fee, payment amount or any other sum of money',
  commitments: 'A promise or obligation: a delivery date, a quantity, an agreed term, a deadline',
  identity: 'Who someone or some company is: a name, legal details, bank details, contact details',
  general: 'Anything else',
};
export interface RiskItem { type: string; entity_key?: string; field?: string; value?: unknown; unit?: string; currency?: string }

export const classifyRisk = (a: Actor, jev: Jev, item: RiskItem) =>
  decide(a, jev, 'risk_tier', { type: 'choice', instructions: 'Which kind of information is this memory item?', criteria: RISK_TIERS }, item);

// --- Confidence scoring for extracted fields ---------------------------------------------------

// Shared with the evaluation harness, so calibration is measured on the question production asks.
export const CONFIDENCE_QUESTION: JevQuestion = { type: 'noul', instructions: 'Does the excerpt state that this field has exactly this value?' };

// Asks Jev, for each field, how likely it is that the document really says that value at the cited
// place. State per field: field name, value, location, and the cited line or cell (if the document
// has text). PDF text is read with unpdf; images have no text to show Jev yet, so their fields stay
// 'pending' for a person (scanned PDFs the same).
// Fields below the threshold, unscored, or hit by an outage are returned in `needsHuman` with a reason.
export async function scoreExtraction(a: Actor, st: Storage, jev: Jev, documentId: string, workflowId?: string): Promise<{ scored: number; needsHuman: { field: string; reason: string }[] }> {
  const [doc] = await a.dal.find<{ type: string; file_path: string; extracted_content: Extraction | null }>('source_documents', { id: documentId });
  const ex = doc?.extracted_content;
  const out = { scored: 0, needsHuman: [] as { field: string; reason: string }[] };
  if (!ex || ex.status !== 'extracted') return out;
  const bytes = await readFile(join(st.root, doc.file_path));
  const { src } = sourceOf(doc, bytes);
  const pages = doc.type === 'pdf' ? await pdfPages(bytes) : undefined;
  let down: string | undefined;
  for (const rec of ex.records) {
    for (const [name, f] of Object.entries(rec.fields)) {
      const loc = f.source.location;
      const n = loc.match(/line (\d+)/)?.[1];
      const excerpt = pages ? pdfExcerpt(pages, loc) : src.cells ? src.cells.get(loc) : n ? src.lines?.[Number(n) - 1] : undefined;
      if (down || excerpt === undefined) {
        out.needsHuman.push({ field: name, reason: down ?? 'Jev cannot read this part of the document yet.' });
        continue;
      }
      const d = await decide(a, jev, 'confidence', CONFIDENCE_QUESTION, { field: name, value: f.value, location: loc, excerpt });
      if (d.ok || d.confidence !== undefined) { f.confidence = { score: d.confidence!, reason: d.ok ? 'Scored by Jev.' : d.reason }; out.scored++; }
      if (!d.ok) { out.needsHuman.push({ field: name, reason: d.reason }); if (d.unavailable || d.reason.includes('not set')) down = d.reason; }
    }
  }
  await a.dal.update('source_documents', { extracted_content: ex }, { id: documentId });
  if (out.needsHuman.length && workflowId) {
    await needsPersonCard(a, workflowId, 'check_fields', 'extract', { ok: false, reason: out.needsHuman.map((n) => `${n.field}: ${n.reason}`).join(' ') }, {
      change: 'Some values from this document could not be checked.', before: null,
      source: { type: 'document', ref: `source_document:${documentId}`, link: `/sources/${documentId}` },
    });
  }
  if (out.needsHuman.length) await appendAudit(a.dal, { actor: 'system', action: 'document.needs_human', entity: `source_document:${documentId}`, after: out, source: `source_document:${documentId}` });
  return out;
}

// Text of each PDF page. A PDF with no text layer (a scan) gives empty pages.
const pdfPages = async (bytes: Buffer) => (await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: false })).text;
// 'page N, line M' -> that line; 'page N' -> the page's text (first 1500 characters). Empty text = nothing to show.
function pdfExcerpt(pages: string[], loc: string): string | undefined {
  const m = loc.match(/page (\d+)(?:, line (\d+))?/);
  const page = m && pages[Number(m[1]) - 1]?.trim();
  if (!page) return undefined;
  return (m[2] ? page.split('\n')[Number(m[2]) - 1] : page.slice(0, EXCERPT))?.trim() || undefined;
}
