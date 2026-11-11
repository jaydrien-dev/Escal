# Setup only you can do

**The full, current guide is `docs/INTEGRATIONS.md`** (all three redirect addresses, every scope, the Google verification limits, Microsoft admin consent, SMTP, voice, WhatsApp). Run `npm run doctor` to check your `.env`. The notes below are the first version and are out of date for the redirect addresses and APIs.


Everything below is optional. Without it, the platform falls back to the slower way (shown in brackets). Put values in `.env` (never in the repo); `.env.example` lists every name.

## 1. Sign in with Google (email, files, calendar)  [fallback: app password]
1. Google Cloud Console > create a project > APIs: enable Gmail API (and Drive, Docs, Sheets, Calendar when those sessions are built).
2. OAuth consent screen: External, "Testing" is enough for pilots (up to 100 test users). Add the pilot users' addresses.
3. Credentials > Create OAuth client ID > Web application. Authorised redirect URI: `<your public address>/settings/mailboxes/oauth/callback`.
4. `.env`: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OAUTH_REDIRECT_BASE_URL=<your public address>`.
5. Before outside customers: Google must verify the app for the Gmail read scope (a separate review, takes weeks).

## 2. Sign in with Microsoft  [fallback: app password]
1. Entra admin centre > App registrations > New registration. Redirect URI (Web): same address as above.
2. API permissions: `IMAP.AccessAsUser.All`, `offline_access`, `openid`, `email`. Some company tenants block IMAP; those use the app-password way.
3. Certificates & secrets > New client secret.
4. `.env`: `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`.

## 3. Daily email digest and invitation emails  [fallback: people open the app; the admin copies invite links]
`.env`: `SMTP_HOST`, `SMTP_PORT` (587 or 465), `SMTP_SECURE` (`true` for 465), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `PUBLIC_BASE_URL`. Any mail service that gives SMTP details works. Decide the sending hour (`DIGEST_HOUR_UTC` in `config/asks.ts`, now 1 = 9am Malaysia).

## 4. Voice input  [fallback: the microphone stays off]
`.env`: `STT_API_KEY` (default provider Groq, model `whisper-large-v3-turbo`). Check the provider's data terms before real data.

## 5. The language model and Jev  [required for anything real]
`.env`: `OPENROUTER_API_KEY`, `LLM_MODEL`, `TYPESAFE_API_KEY`. Run `npm run evals` on the chosen model first.

## 6. Keys for storing logins safely
`.env`: `CREDENTIAL_KEY` (64 hex characters, `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Keep a copy somewhere safe: without it, stored mailbox logins cannot be read.
