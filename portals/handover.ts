import { askForm, WAIT_MS } from '../chat/forms.ts';
import type { TenantDal } from '../tenancy/dal.ts';

// A one-time code is just a form with one secret field (chat/forms.ts): any member can answer, nothing is stored, the platform types it. Kept as a small wrapper so a job
// that only needs a code says so in one line.
export { WAIT_MS };
export async function askForCode(dal: TenantDal, runId: string, question: string, waitMs = WAIT_MS, threadId?: string | null): Promise<string | null> {
  const a = await askForm(dal, { runId, threadId, waitMs, spec: { title: 'A code is needed', intro: question.slice(0, 300), fields: [{ key: 'code', label: 'Code', type: 'code' }], remember: null } });
  return a?.values.code ?? null;
}
