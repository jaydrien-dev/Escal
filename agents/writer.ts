// The only text writer agents use: claude-sonnet-5-5 (CLAUDE.md), over the Messages API with fetch.
// It writes drafts. It never decides anything typed (routing, classification, confidence, risk): Jev does.
export const MODEL = 'claude-sonnet-5-5';

export interface Writer { model: string; promptVersion: string; write(instructions: string, input: string): Promise<string> }

// The earlier turns of a chat, oldest first, as text for a prompt. Every chat agent gets the same last six.
export type Turn = { role: 'user' | 'agent'; content: string };
export const earlier = (history: Turn[] = []) => history.slice(-6).map((m) => `${m.role === 'user' ? 'Person' : 'You'}: ${m.content}`).join('\n');

// ponytail: not exercised against the live API in this build (needs a key); tests use a stub.
export function claudeWriter(promptVersion: string, apiKey = process.env.ANTHROPIC_API_KEY): Writer {
  return {
    model: MODEL, promptVersion,
    async write(instructions, input) {
      if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, max_tokens: 2048, system: instructions, messages: [{ role: 'user', content: input }] }),
      });
      if (!res.ok) throw new Error(`writer failed: HTTP ${res.status}`);
      const body = (await res.json()) as { content: { type: string; text?: string }[] };
      return body.content.find((c) => c.type === 'text')?.text?.trim() ?? '';
    },
  };
}
