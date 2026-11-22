import { afterEach, expect, test, vi } from 'vitest';
import { llmBrain } from '../agents/llm.ts';

// A model call that never answers must end (found live, 22 Nov 2026: a helper sat for minutes on one call), so the job's own retry can take over.
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

test('a model call that hangs is cut off after the timeout', async () => {
  vi.stubEnv('OPENROUTER_API_KEY', 'test-key'); vi.stubEnv('LLM_TIMEOUT_MS', '50');
  vi.stubGlobal('fetch', (_u: string, init: { signal: AbortSignal }) => new Promise((_ok, no) => init.signal.addEventListener('abort', () => no(init.signal.reason))));
  await expect(llmBrain({ system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], maxTokens: 10 })).rejects.toThrow();
});
