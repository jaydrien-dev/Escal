import { afterEach, expect, test, vi } from 'vitest';
import { complete, modelName } from '../agents/llm.ts';
import { CUT_NOTE, llmWriter } from '../agents/writer.ts';
import { llmDrafter } from '../workflows/builder.ts';
import { llmAssist } from '../extraction/extract.ts';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

type Call = [string, { headers: Record<string, string>; body: string }];
const setup = (ok = true, json: unknown = { choices: [{ message: { content: ' hello ' } }] }) => {
  vi.stubEnv('LLM_MODEL', 'vendor/cheap-model'); vi.stubEnv('OPENROUTER_API_KEY', 'or-key');
  const f = vi.fn(async () => ({ ok, status: ok ? 200 : 401, json: async () => json }));
  vi.stubGlobal('fetch', f);
  return () => f.mock.calls[0] as unknown as Call;
};

test('every text model call goes to OpenRouter with the model id from the environment', async () => {
  const call = setup();
  expect(await complete({ system: 'be brief', user: 'hi', maxTokens: 10 })).toBe('hello');
  const [url, init] = call();
  expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
  expect(init.headers.authorization).toBe('Bearer or-key');
  expect(JSON.parse(init.body)).toMatchObject({ model: 'vendor/cheap-model', messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hi' }] });
  // What the audit trail records is the model actually used, for the writer, the Builder and extraction alike.
  expect([llmWriter('p1').model, llmDrafter().model, llmAssist().model]).toEqual(['vendor/cheap-model', 'vendor/cheap-model', 'vendor/cheap-model']);
});

test('a PDF is sent as a file and a picture as an image', async () => {
  let call = setup();
  await complete({ user: 'read it', maxTokens: 10, media: { kind: 'pdf', bytes: Buffer.from('%PDF-1') } });
  let content = JSON.parse(call()[1].body).messages[0].content;
  expect(content[0]).toMatchObject({ type: 'file', file: { filename: 'document.pdf', file_data: expect.stringMatching(/^data:application\/pdf;base64,/) } });
  expect(content[1]).toEqual({ type: 'text', text: 'read it' });
  vi.unstubAllGlobals();
  call = setup();
  await complete({ user: 'read it', maxTokens: 10, media: { kind: 'image', bytes: Buffer.from('x'), mediaType: 'image/jpeg' } });
  content = JSON.parse(call()[1].body).messages[0].content;
  expect(content[0]).toMatchObject({ type: 'image_url', image_url: { url: expect.stringMatching(/^data:image\/jpeg;base64,/) } });
});

test('a half-set setup fails loudly: no quiet fallback to another model or provider', async () => {
  vi.stubEnv('LLM_MODEL', ''); vi.stubEnv('OPENROUTER_API_KEY', '');
  expect(() => modelName()).toThrow('LLM_MODEL is not set');
  await expect(llmWriter('p1').write('s', 'i')).rejects.toThrow('OPENROUTER_API_KEY is not set');
  vi.stubEnv('OPENROUTER_API_KEY', 'or-key');
  await expect(complete({ user: 'hi', maxTokens: 10 })).rejects.toThrow('LLM_MODEL is not set');
  setup(false, {});
  await expect(complete({ user: 'hi', maxTokens: 10 })).rejects.toThrow('HTTP 401');
});

test('a reply or a document read that hit the limit is never used half-finished', async () => {
  setup(true, { choices: [{ message: { content: 'The quote is for 5' }, finish_reason: 'length' }] });
  expect(await llmWriter('p1').write('Write.', 'x')).toBe(CUT_NOTE);
  await expect(llmAssist().extract({ target: 'prices', documentId: 'd', kind: 'text', text: '1: x', glossary: [] })).rejects.toThrow('ran out of room');
});

// --- typed readers forgive the usual slips in a model's JSON ------------------------------------------------------------------------------------
import { llmClientReader, llmQuoter, readJson } from '../agents/llm.ts';

test('readJson takes the first complete object or array and forgives fences, words around it, curly quotes and trailing commas', () => {
  expect(readJson('```json\n{"name":"Acme"}\n```')).toEqual({ name: 'Acme' });
  expect(readJson('Sure! Here it is: {"name": "Acme",} hope that helps')).toEqual({ name: 'Acme' });
  expect(readJson('{“name”: “Acme”}')).toEqual({ name: 'Acme' });
  expect(readJson('{"a":"}{"}')).toEqual({ a: '}{' }); // brackets inside a string do not count
  expect(readJson('Records: [{"x":1},{"x":2}]')).toEqual([{ x: 1 }, { x: 2 }]);
  expect(readJson('{"name"} and then {"name":"Beta"}')).toEqual({ name: 'Beta' }); // the first is not JSON, the next is
  expect(readJson('{"name"}')).toBeNull();
  expect(readJson('no json here')).toBeNull();
  expect(readJson('{"unclosed": 1')).toBeNull();
});

test('a reader whose model sends broken JSON falls back to "not read" instead of failing', async () => {
  setup(true, { choices: [{ message: { content: '{"name"}' }, finish_reason: 'stop' }] });
  expect(await llmClientReader('A customer wants a quote but did not say who they are')).toBeNull();
  vi.unstubAllGlobals();
  setup(true, { choices: [{ message: { content: '```json\n{"name": "Acme Ltd",}\n```' }, finish_reason: 'stop' }] });
  expect(await llmClientReader('New client Acme Ltd')).toEqual({ name: 'Acme Ltd' });
  vi.unstubAllGlobals();
  setup(true, { choices: [{ message: { content: '{"lines": [{"item": "WIDGET-A", "quantity": 5,}' }, finish_reason: 'stop' }] });
  expect(await llmQuoter('5 widget-a', ['WIDGET-A'])).toBeNull();
});

test("an email address is never taken as a client's name", async () => {
  setup(true, { choices: [{ message: { content: '{"name": "gamma@x.example.test"}' }, finish_reason: 'stop' }] });
  expect(await llmClientReader('Someone at gamma@x.example.test wants a quote')).toEqual({});
});
