import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';

// `npm run doctor`: checks the setup in .env, one integration at a time, and says what to do next. It prints no secret, only whether a value looks right
// and, where it is free to ask, whether the service accepts it. Nothing is changed anywhere.
export type Level = 'ok' | 'todo' | 'bad' | 'later';
export interface Line { area: string; level: Level; text: string }
type Env = Record<string, string | undefined>;
const has = (e: Env, k: string) => !!(e[k] ?? '').trim();

// The checks that need no network: the shape of every value.
export function checkEnv(e: Env): Line[] {
  const out: Line[] = [];
  const add = (area: string, level: Level, text: string) => out.push({ area, level, text });

  // sealing key
  const k = (e.CREDENTIAL_KEY ?? '').trim();
  if (!k) add('Credential key', 'todo', 'CREDENTIAL_KEY is empty. Make one: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))". Without it no mailbox or file account can be connected, and two-step sign-in cannot be turned on.');
  else if (/^[0-9a-f]{64}$/i.test(k) || Buffer.from(k, 'base64').length === 32) add('Credential key', 'ok', 'CREDENTIAL_KEY is the right length. Keep a copy somewhere safe: if it is lost, stored logins cannot be read.');
  else add('Credential key', 'bad', 'CREDENTIAL_KEY must be 64 hex characters (32 bytes).');

  // the public address, which every sign-in redirects to
  const base = (e.OAUTH_REDIRECT_BASE_URL ?? '').trim();
  if (!base) add('Public address', 'todo', 'OAUTH_REDIRECT_BASE_URL is empty. It is the address people open, for example https://app.yourdomain.com (no path, no trailing slash).');
  else if (!/^https:\/\/[^/\s]+$/.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) add('Public address', 'bad', 'OAUTH_REDIRECT_BASE_URL must be https://your.domain with no path (http only for localhost).');
  else {
    add('Public address', 'ok', `OAUTH_REDIRECT_BASE_URL is ${base}. Register these three redirect URIs, exactly, with Google and with Microsoft: ${['/settings/connect/oauth/callback', '/settings/mailboxes/oauth/callback', '/settings/workplace/oauth/callback'].map((p) => base + p).join('  ')}`);
  }

  // Google
  const gid = (e.GOOGLE_CLIENT_ID ?? '').trim(), gsec = (e.GOOGLE_CLIENT_SECRET ?? '').trim();
  if (!gid && !gsec) add('Google', 'todo', 'No Google sign-in yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET). Without it people use an app password instead.');
  else if (!/\.apps\.googleusercontent\.com$/.test(gid)) add('Google', 'bad', 'GOOGLE_CLIENT_ID should end in .apps.googleusercontent.com (copy it from Google Cloud Console, Credentials, your OAuth client).');
  else if (!/^GOCSPX-/.test(gsec)) add('Google', 'bad', 'GOOGLE_CLIENT_SECRET should start with GOCSPX-. Copy it from the same OAuth client.');
  else add('Google', 'ok', 'Google client id and secret look right. In Google Cloud also enable the Google Drive API and the Google Calendar API, and keep the consent screen on a neutral app name.');

  // Microsoft
  const mid = (e.MICROSOFT_CLIENT_ID ?? '').trim(), msec = (e.MICROSOFT_CLIENT_SECRET ?? '').trim();
  if (!mid && !msec) add('Microsoft', 'todo', 'No Microsoft sign-in yet (MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET). Without it people use an app password instead.');
  else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(mid)) add('Microsoft', 'bad', 'MICROSOFT_CLIENT_ID should be a GUID: the "Application (client) ID" on the app registration overview.');
  else if (!msec || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(msec)) add('Microsoft', 'bad', 'MICROSOFT_CLIENT_SECRET must be the secret VALUE (shown once when created), not the secret ID (a GUID).');
  else add('Microsoft', 'ok', 'Microsoft client id and secret look right. Remember the secret expires (24 months at most): put the date in a calendar.');

  // models
  if (!has(e, 'OPENROUTER_API_KEY')) add('Language model', 'todo', 'OPENROUTER_API_KEY is empty.');
  else if (!/^sk-or-/.test(e.OPENROUTER_API_KEY!.trim())) add('Language model', 'bad', 'OPENROUTER_API_KEY should start with sk-or-.');
  else add('Language model', has(e, 'LLM_MODEL') ? 'ok' : 'todo', has(e, 'LLM_MODEL') ? `OpenRouter key is set; model ${e.LLM_MODEL}${e.LLM_EFFORT ? `, effort ${e.LLM_EFFORT}` : ''}.` : 'LLM_MODEL is empty (for example anthropic/claude-haiku-5.5).');
  add('Jev', has(e, 'TYPESAFE_API_KEY') ? 'ok' : 'todo', has(e, 'TYPESAFE_API_KEY') ? 'TYPESAFE_API_KEY is set.' : 'TYPESAFE_API_KEY is empty. Without it a person decides everything Jev would decide.');
  add('Voice input', has(e, 'STT_API_KEY') ? 'ok' : 'later', has(e, 'STT_API_KEY') ? 'STT_API_KEY is set.' : 'Optional: STT_API_KEY turns the microphone on.');

  // mail out
  const smtp = ['SMTP_HOST', 'SMTP_FROM'].map((x) => has(e, x));
  if (!smtp[0] && !smtp[1]) add('Email out', 'later', 'Optional until you want the daily digest and sending to clients: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, PUBLIC_BASE_URL.');
  else if (!smtp[0] || !smtp[1]) add('Email out', 'bad', 'SMTP_HOST and SMTP_FROM must both be set.');
  else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.SMTP_FROM!.replace(/^.*<|>$/g, '').trim())) add('Email out', 'bad', 'SMTP_FROM must be an address (or Name <address>) on a domain you have verified with the mail service.');
  else add('Email out', 'ok', `SMTP is set for ${e.SMTP_HOST}:${e.SMTP_PORT || 587}.`);

  add('WhatsApp (Twilio)', 'later', 'On hold. Needs a Twilio account, a Meta-verified business and an approved sender; see docs/INTEGRATIONS.md.');
  return out;
}

// The checks that ask a service, only for things that are free to ask.
async function live(e: Env): Promise<Line[]> {
  const out: Line[] = [];
  if (/^sk-or-/.test((e.OPENROUTER_API_KEY ?? '').trim())) {
    try {
      const r = await fetch(`${e.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1'}/key`, { headers: { authorization: `Bearer ${e.OPENROUTER_API_KEY!.trim()}` }, signal: AbortSignal.timeout(8000) });
      const j = (await r.json().catch(() => ({}))) as { data?: { usage?: number; limit?: number | null } };
      if (!r.ok) out.push({ area: 'Language model (live)', level: 'bad', text: `OpenRouter did not accept the key (HTTP ${r.status}).` });
      else {
        const c = await (await fetch(`${e.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1'}/credits`, { headers: { authorization: `Bearer ${e.OPENROUTER_API_KEY!.trim()}` }, signal: AbortSignal.timeout(8000) })).json().catch(() => ({})) as { data?: { total_credits?: number; total_usage?: number } };
        const left = c.data?.total_credits !== undefined ? c.data.total_credits - (c.data.total_usage ?? 0) : null;
        out.push({ area: 'Language model (live)', level: left !== null && left < 2 ? 'bad' : 'ok', text: `OpenRouter accepts the key${left !== null ? `; about $${left.toFixed(2)} of credit left${left < 2 ? ': add credit' : ''}` : ''}${j.data?.limit ? `; this key is capped at $${j.data.limit}` : '. Consider a spending cap on the key.'}` });
        if (e.LLM_MODEL) {
          const m = (await (await fetch(`${e.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1'}/models`, { signal: AbortSignal.timeout(8000) })).json().catch(() => ({}))) as { data?: { id: string }[] };
          if (m.data && !m.data.some((x) => x.id === e.LLM_MODEL)) out.push({ area: 'Language model (live)', level: 'bad', text: `OpenRouter has no model called ${e.LLM_MODEL}.` });
        }
      }
    } catch { out.push({ area: 'Language model (live)', level: 'bad', text: 'Could not reach OpenRouter from here.' }); }
  }
  if (has(e, 'SMTP_HOST')) {
    const ok = await new Promise<boolean>((done) => { const s = connect({ host: e.SMTP_HOST!, port: Number(e.SMTP_PORT || 587), timeout: 6000 }, () => { s.destroy(); done(true); }); s.on('error', () => done(false)); s.on('timeout', () => { s.destroy(); done(false); }); });
    out.push({ area: 'Email out (live)', level: ok ? 'ok' : 'bad', text: ok ? `Reached ${e.SMTP_HOST}:${e.SMTP_PORT || 587}. (Login is only tried when a real email is sent.)` : `Could not reach ${e.SMTP_HOST}:${e.SMTP_PORT || 587}. Check the host and port, and that your network allows outgoing mail.` });
  }
  return out;
}

const MARK: Record<Level, string> = { ok: 'OK   ', todo: 'TODO ', bad: 'FIX  ', later: 'LATER' };
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const lines = [...checkEnv(process.env), ...(await live(process.env))];
  for (const l of lines) console.log(`${MARK[l.level]} ${l.area.padEnd(24)} ${l.text}`);
  console.log(`\n${lines.filter((l) => l.level === 'ok').length} ok, ${lines.filter((l) => l.level === 'todo').length} to do, ${lines.filter((l) => l.level === 'bad').length} to fix, ${lines.filter((l) => l.level === 'later').length} for later.`);
  process.exitCode = lines.some((l) => l.level === 'bad') ? 1 : 0;
}
