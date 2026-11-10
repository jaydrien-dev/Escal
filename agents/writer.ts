// The only text writer agents use: the OpenRouter model named in LLM_MODEL (see llm.ts).
// It writes drafts. It never decides anything typed (routing, classification, confidence, risk): Jev does.
import { complete, CutOffError, modelName, readJson } from './llm.ts';

// check (optional): a second look at a draft against the material it was written from; returns what the material does not support (see checks.ts).
export interface Writer { model: string; promptVersion: string; write(instructions: string, input: string): Promise<string>; check?(draft: string, material: string): Promise<string[]> }

// Honest by default (lessons from customer reviews of a competitor, 6 Nov 2026). The model only writes text. It is told so, and if its text
// still claims that something was sent, saved, tested or finished, a plain note is added for the person reading it. Only the platform
// states what was done, and only from a check it recorded itself.
export const HONEST = 'You only write text for a person to check. Never say or imply that anything was sent, saved, changed, booked, paid, tested, verified, fixed or finished.';
const CLAIM = /\b(?:I|we)(?:'ve|\s+have)?\s+(?:just\s+|already\s+|successfully\s+)?(?:sent|emailed|submitted|published|deployed|tested|verified|confirmed|completed|finished|fixed|updated|saved|booked|paid|ordered|placed|scheduled|built|created|set\s+up|added|configured|implemented|generated|activated|launched|documented|captured)\b|\b(?:has|have)\s+been\s+(?:built|created|set\s+up|added|configured|implemented|generated|activated|launched|saved|sent|completed)\b|\ball (?:the )?tests? (?:have )?pass(?:ed)?\b|\bsuccessfully\b|\bnow live\b|\beverything (?:is )?(?:working|fine)\b|\bworking (?:correctly|perfectly)\b/i;
export const NOT_DONE = '[Note for you, not part of the text: this is only text. Nothing was sent, saved, changed or tested.]';
export const guardClaims = (text: string) => (CLAIM.test(text) ? `${text.trim()}\n\n${NOT_DONE}` : text);

// The earlier turns of a chat, oldest first, as text for a prompt. Every chat agent gets the same last six.
export type Turn = { role: 'user' | 'agent'; content: string };
export const earlier = (history: Turn[] = []) => history.slice(-6).map((m) => `${m.role === 'user' ? 'Person' : 'You'}: ${m.content}`).join('\n');

// ponytail: not exercised against the live API in this build (needs a key); tests use a stub.
export const CUT_NOTE = 'The model ran out of room before it finished, so nothing is shown. Ask again, or ask for less at a time.';
export function llmWriter(promptVersion: string): Writer {
  return {
    get model() { return modelName(); }, promptVersion,
    // A reply that hit the limit is never shown half-finished: the person gets a plain note instead (founder, 10 Nov 2026).
    write: async (instructions, input) => {
      try { return guardClaims(await complete({ system: `${instructions}\n\n${HONEST}`, user: input, maxTokens: 4096, strict: true })); }
      catch (e) { if (e instanceof CutOffError) return CUT_NOTE; throw e; }
    },
    check: async (draft, material) => {
      const out = await complete({ user: `Material the writer was given:\n${material.slice(0, 6000)}\n\nDraft email:\n${draft.slice(0, 3000)}\n\nList every statement of fact, figure, date, promise or policy in the draft that the material does NOT support. Greetings, thanks and "we will check and come back to you" are fine. Reply JSON only: {"unsupported":["<short quote>", ...]}, an empty list if all of it is supported.`, maxTokens: 1500, strict: true, effort: 'low' });
      const list = (readJson(out) as { unsupported?: unknown } | null)?.unsupported;
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 5).map((x) => `not supported by the material: "${x.slice(0, 100)}"`) : [];
    },
  };
}
