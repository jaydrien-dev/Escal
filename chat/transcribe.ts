import { AccountError, type Actor } from '../accounts/accounts.ts';
import { appendAudit } from '../audit/audit.ts';

// Voice input (founder, 5 Nov 2026: "use the cheapest one"). Speech to text through any OpenAI-compatible
// /audio/transcriptions endpoint. The default is Groq whisper-large-v3-turbo, the cheapest hosted option found
// (about $0.04 per audio hour per third-party price lists; check Groq's own page before real use).
// Off until STT_API_KEY is set. For a self-hosted install set STT_BASE_URL to a local Whisper server.
// The audio is sent when a person presses the microphone and is not stored. The text only fills the message box:
// nothing reaches an agent until the person presses Send. The audit entry holds the size, never the audio or the words.
export const MAX_AUDIO = 5_000_000;
export const sttEnabled = () => !!process.env.STT_API_KEY;

export async function transcribe(a: Actor, bytes: Buffer, mediaType: string): Promise<string> {
  const key = process.env.STT_API_KEY;
  if (!key) throw new AccountError('Voice input is not set up yet.');
  if (!/^audio\//.test(mediaType)) throw new AccountError('That is not a recording.');
  if (!bytes.length || bytes.length > MAX_AUDIO) throw new AccountError('That recording is empty or too long. Try a shorter one.');
  const base = process.env.STT_BASE_URL ?? 'https://api.groq.com/openai/v1';
  const form = new FormData();
  form.set('model', process.env.STT_MODEL ?? 'whisper-large-v3-turbo');
  form.set('response_format', 'json');
  form.set('file', new File([new Uint8Array(bytes)], 'recording.webm', { type: mediaType }));
  let text: string;
  try {
    const res = await fetch(`${base}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = String(((await res.json()) as { text?: string }).text ?? '').trim();
  } catch { throw new AccountError('Could not turn that into text. Nothing was saved. Try again, or type it.'); }
  await appendAudit(a.dal, { actor: a.profileId, action: 'chat.voice_transcribed', entity: `profile:${a.profileId}`, after: { bytes: bytes.length, host: new URL(base).host } });
  return text;
}
