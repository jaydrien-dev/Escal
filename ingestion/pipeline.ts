import type { Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';
import { extractDocument, type Assist, type Extraction, type Storage } from '../extraction/extract.ts';
import { ingest, type Ingested } from './ingest.ts';

// The routing interface. Session 4 plugs Jev in here. Routing is never done by an LLM, and
// until Jev exists nothing is routed: every item goes to a person.
export interface RouteItem { documentId: string; type: string; filename: string; attachmentIds: string[] }
export type RouteResult =
  | { routed: true; label: string; confidence: number | 'pending' }
  | { routed: false; reason: string };
export type Router = (item: RouteItem) => Promise<RouteResult>;

export const pendingRouter: Router = async () => ({ routed: false, reason: 'Routing is not connected yet (Jev, Session 4). A person decides.' });

export interface Received { ingested: Ingested; extractions: Record<string, Extraction>; route?: RouteResult }

// Ingest, extract (the email and each attachment), then route the item. A duplicate is stored
// once and not processed again. A router that fails means a human decides.
export async function receive(
  a: Actor, st: Storage, assist: Assist, router: Router, input: { filename: string; bytes: Buffer },
): Promise<Received> {
  const ingested = await ingest(a, st, input);
  if (ingested.duplicate) return { ingested, extractions: {} };
  const extractions: Record<string, Extraction> = {};
  for (const d of [ingested, ...ingested.attachments]) extractions[d.id] = await extractDocument(a, st, assist, d.id);
  const route = await router({
    documentId: ingested.id, type: ingested.type, filename: input.filename, attachmentIds: ingested.attachments.map((x) => x.id),
  }).catch((e): RouteResult => ({ routed: false, reason: `Routing failed: ${e instanceof Error ? e.message : String(e)}` }));
  await appendAudit(a.dal, {
    actor: 'system', action: route.routed ? 'document.routed' : 'document.needs_human', entity: `source_document:${ingested.id}`,
    after: route, source: `source_document:${ingested.id}`,
  });
  return { ingested, extractions, route };
}
