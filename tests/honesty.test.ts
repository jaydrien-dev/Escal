import { afterEach, expect, test, vi } from 'vitest';
import { guardClaims, HONEST, llmWriter, NOT_DONE } from '../agents/writer.ts';
import { createWorkflow } from '../approvals/approvals.ts';
import { createDraft, requestWorkflowActivation, sandboxRun } from '../workflows/engine.ts';
import { appDb, org } from './helpers.ts';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

// Lessons from customers of a competitor (6 Nov 2026): it said tests passed when they had not, and that things were sent or fixed when they were not.
test('text that claims something was sent, tested or finished gets a plain note; ordinary drafts are left alone', () => {
  for (const claim of ['I have sent the email to the client.', "I've tested it and everything is working.", 'All tests passed.', 'We successfully updated the price sheet.', 'The page is now live.', 'I just confirmed the booking.', 'It is working perfectly.']) {
    expect(guardClaims(claim), claim).toBe(`${claim}\n\n${NOT_DONE}`);
  }
  for (const fine of ['Dear Sam, here is the quote for 10 widgets. Please let me know if it works for you.', 'Step: draft the reply. The inputs do not say which supplier; that is missing.', 'Payment is due within 30 days.']) expect(guardClaims(fine)).toBe(fine);
  expect(NOT_DONE).toContain('Nothing was sent, saved, changed or tested');
});

test('every model-written text is told it only writes text, and its claims are caught, whichever agent asked', async () => {
  vi.stubEnv('LLM_MODEL', 'vendor/cheap-model'); vi.stubEnv('OPENROUTER_API_KEY', 'k');
  const bodies: { messages: { role: string; content: string }[] }[] = [];
  vi.stubGlobal('fetch', async (_u: string, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'I have sent the reply and all tests passed.' } }] }) };
  });
  const out = await llmWriter('p1').write('Write a reply.', 'Client asks for a quote.');
  expect(bodies[0].messages[0].content).toContain('Write a reply.');
  expect(bodies[0].messages[0].content).toContain(HONEST);
  expect(out.endsWith(NOT_DONE)).toBe(true);
});

test('the activation card does not say a test on made-up data shows the workflow is right', async () => {
  const db = await appDb();
  const { actor: admin } = await org(db);
  const wf = await createWorkflow(admin, 'W');
  const r = await createDraft(admin.dal, wf, { name: 'Read requests', summary: 'Read a request.', trigger: { type: 'manual', label: 'You start it' }, steps: [{ id: 's1', type: 'extract', label: 'Read the request' }] }, 'agent:builder');
  await sandboxRun(admin.dal, r.versionId!);
  const id = await requestWorkflowActivation(admin, r.versionId!);
  const [card] = await admin.dal.find<{ proposal: { confidence: { reason: string } } }>('approvals', { id });
  expect(card.proposal.confidence.reason).toContain('ran without errors');
  expect(card.proposal.confidence.reason).toContain('does not show it is right for your real work');
  expect(card.proposal.confidence.reason).not.toMatch(/\bpassed\b/);
});
