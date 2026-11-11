# Getting every key and credential (11 Nov 2026)

Run `npm run doctor` after each step. It reads `.env`, says what looks right and what to fix, prints no secret, and asks a service only where that is free (OpenRouter and the mail server).

Console screens change. The names below are the ones Google, Microsoft and Twilio use at the time of writing; if a button has moved, search the console for the name in quotes.

**Two rules for everything that follows**
1. The app's name appears on Google's and Microsoft's consent screens, which customers see. The product name is not cleared for external use (CLAUDE.md), so use a neutral name such as "Business Assistant" and add the real name later.
2. Secrets go only in `.env` on the server (never in the repo, never in chat). Every secret below has the variable name next to it.

---

## 0. Before any sign-in: a public address and four basic values

| Value | What it is | How to get it |
|---|---|---|
| `OAUTH_REDIRECT_BASE_URL` | The https address people open, no path, for example `https://app.yourdomain.com` | You need a domain and a server with https. For trying things on your own computer, `http://localhost:3000` works with Google and Microsoft. |
| `PUBLIC_BASE_URL` | Same address, used for the links in emails. Leave empty to reuse the one above. | Same. |
| `CREDENTIAL_KEY` | Seals every stored login and two-step secret | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Save a copy in a password manager. If it is lost, stored logins cannot be read and must be reconnected. |
| `DATABASE_URL`, `STORAGE_ROOT` | The database and where original files are kept | A managed Postgres (any provider) and a disk that survives restarts. Turn on backups for both before real data (open items A21, A22). |

**Starting on your own computer first (localhost).** Put `OAUTH_REDIRECT_BASE_URL=http://localhost:3000` in `.env` (Google and Microsoft both accept `http` for localhost only). Then run the real app with a database that is kept between runs:
1. In `.env` add, once: `FIRST_ADMIN_EMAIL=you@example.com`, `FIRST_ADMIN_PASSWORD=<12 or more characters>`, `ORG_NAME=My business`.
2. `npm start`. It prints a two-step sign-in secret once: add it to an authenticator app. Then delete `FIRST_ADMIN_PASSWORD` from `.env`.
3. Open `http://localhost:3000`, sign in with the email, the password and the 6-digit code.
Your data is in `./data` and your files in `./storage` (both ignored by git); stopping and starting again keeps them. `npm run demo` is the throwaway version with sample data. The `DATABASE_URL` line in `.env` is not read by anything yet (a hosted Postgres is a later step).

**How to register the redirect addresses** (the same three, with `http://localhost:3000` as the base):
- **Google:** Cloud Console > APIs & Services > Credentials > click your OAuth client name > **Authorised redirect URIs** > **+ Add URI**, three times > **Save**. Leave "Authorised JavaScript origins" empty. It can take a few minutes to apply.
- **Microsoft:** Entra > App registrations > your app > **Authentication** > **Add a platform > Web**, enter the first address > Configure; then **Add URI** twice for the others > **Save**. Do not tick the implicit-grant boxes.
- They must match character for character: no trailing slash, `http` not `https`, `localhost` not `127.0.0.1`.

**The three redirect addresses.** Every sign-in below needs these registered exactly, with Google and with Microsoft (replace the base):
```
https://app.yourdomain.com/settings/connect/oauth/callback      one sign-in for mail, files and calendar
https://app.yourdomain.com/settings/mailboxes/oauth/callback    mail only
https://app.yourdomain.com/settings/workplace/oauth/callback    files and calendar only
```

---

## 1. Google (mail, Drive files, Calendar)  ->  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`

What the platform asks for, all read only by default:
| Scope | For | Google calls it |
|---|---|---|
| `https://mail.google.com/` | reading mail over IMAP (Google offers nothing narrower for IMAP) | restricted |
| `drive.readonly` | reading the files and folders an admin picks | restricted |
| `calendar.readonly` | reading events | sensitive |
| `drive.file`, `calendar.events` | only if an admin ticks "allow saving" later | non-sensitive / sensitive |

Steps:
1. Go to `console.cloud.google.com`. Create a project (name it neutrally).
2. **APIs & Services > Library**: enable **Google Drive API** and **Google Calendar API**. You do not need the Gmail API (mail is read over IMAP).
3. **APIs & Services > OAuth consent screen** (now often under "Google Auth Platform"): user type **External**. App name: the neutral name. Support email and developer contact: yours. Add your domain under authorised domains.
4. **Data Access / Scopes**: add the five scopes above (use the search box with the names).
5. **Audience / Test users**: while the app is in **Testing**, add each pilot person's Google address. Up to 100 testers.
6. **Credentials > Create credentials > OAuth client ID > Web application**. Under **Authorised redirect URIs** add the three addresses above. Create.
7. Copy the **client ID** (ends `.apps.googleusercontent.com`) and **client secret** (starts `GOCSPX-`) into `.env`.

**Two limits to know about, because they decide how you pilot:**
- In **Testing**, Google reports that refresh tokens expire after **7 days**, so every pilot person has to reconnect weekly. Moving the app to **In production** (Audience > Publish app) removes that, but then the app is "unverified": it shows a warning screen and is capped at 100 users until Google verifies it. I found this in Google's developer forums, not on a current Google page, so test it with one account before relying on it.
- Because mail and Drive are **restricted** scopes, Google requires a verification and a **security assessment (CASA)** before you can serve outside customers, takes weeks and is repeated yearly ([Google's restricted scope page](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)). Start it as soon as you have a domain, a privacy policy page and a short demo video. Until then, pilots run in Testing, with the weekly reconnect.
- Alternative for a Google Workspace customer that wants it sooner: that customer's own admin creates the OAuth client inside their Workspace and sets the audience to **Internal** (no verification). That means one client per customer, so only worth it for a large account.

Test: connect your own Gmail in Settings > "Connect your mail, files and calendar" > Connect with Google.

---

## 2. Microsoft (mail, OneDrive and SharePoint files, Calendar)  ->  `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`

1. Go to `entra.microsoft.com` (Microsoft Entra admin centre) > **Identity > Applications > App registrations > New registration**.
2. Name: neutral. **Supported account types: "Accounts in any organizational directory and personal Microsoft accounts"** (the platform uses the `common` endpoint, so it must be this one).
3. **Redirect URI**: platform **Web**, add the first address; after creating, open **Authentication** and add the other two.
4. **API permissions > Add a permission**, all **Delegated**:
   - **Microsoft Graph**: `Files.Read.All`, `Sites.Read.All`, `Calendars.Read`, `offline_access`. (Later, only if saving is switched on: `Files.ReadWrite`, `Calendars.ReadWrite`.)
   - **APIs my organization uses > Office 365 Exchange Online**: `IMAP.AccessAsUser.All`.
5. **Certificates & secrets > New client secret.** Copy the **Value** immediately (it is shown once). Do not copy the "Secret ID". Put the expiry date (24 months at most) in a calendar.
6. **Overview**: copy **Application (client) ID** into `MICROSOFT_CLIENT_ID`; the secret value into `MICROSOFT_CLIENT_SECRET`.

What to expect for customers:
- **Personal Outlook.com accounts**: the person consents themselves; works.
- **Company (Microsoft 365) accounts**: the company's admin usually has to approve the app once (`Sites.Read.All` always needs an admin), and many companies have **IMAP switched off**. Microsoft's own guidance is that an app needs tenant admin consent in each tenant before it can use IMAP ([Microsoft: authenticate an IMAP app with OAuth](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)). Send that admin the consent link the sign-in produces, and tell them IMAP must be enabled for the mailbox. Where it is not allowed, the person uses the app-password way or the forwarding address.
- **Publisher verification** (Entra > the app > Branding & properties > "Publisher domain" and "Add MPN ID"): not required to start, but without it company users see an "unverified" banner and some companies block the app entirely. It needs a free Microsoft Partner Network account and a verified domain. I did not find an official page that spells out the current steps, so follow the Entra "Publisher verification" blade.

Test: connect a personal Outlook account first, then a work one.

---

## 3. The language model  ->  `OPENROUTER_API_KEY`, `LLM_MODEL`, `LLM_EFFORT`
1. `openrouter.ai` > sign in > **Keys > Create key**. **Set a credit limit on the key** (a runaway loop then cannot spend more).
2. **Credits**: add credit. At the last check about $0.8 was left; with chat on high effort that is a few days of real use.
3. `.env`: `OPENROUTER_API_KEY=sk-or-...`, `LLM_MODEL=anthropic/claude-haiku-5.5`, `LLM_EFFORT=high`.

## 4. Jev (decisions)  ->  `TYPESAFE_API_KEY`
Create the key in your TypeSafe account (Jev). Without it the platform stops and asks a person for every routing and risk decision, by design. `JEV_BASE_URL` stays unset unless you self-host.

## 5. Email out (daily digest, invitations, sending to clients)  ->  `SMTP_*`
Use a transactional mail service (Amazon SES, Postmark, Mailgun, Brevo or similar), not a personal Gmail.
1. Create an account and **add your sending domain**; the service gives you DNS records to add (SPF, DKIM, and add a DMARC record). Wait until it shows "verified".
2. Create an SMTP user. Note host, port (587 with `SMTP_SECURE=false`, or 465 with `true`), user and password.
3. `.env`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` (an address on the verified domain, for example `Business Assistant <hello@yourdomain.com>`), `PUBLIC_BASE_URL`.
4. Sending to clients also needs an admin to switch on "third-party send" in Settings (off by default).

## 6. Voice input (microphone)  ->  `STT_API_KEY`
Default provider is Groq: `console.groq.com` > API keys > create. Any OpenAI-compatible speech-to-text service works with `STT_BASE_URL` and `STT_MODEL`. Check the provider's data terms before real data.

## 7. Forwarding address (optional)  ->  `INBOUND_EMAIL_ADDRESS`
A mailbox that receives forwarded mail, for example a Gmail account you own. Each organisation gets a private plus-address on it. Connect that mailbox like any other (section 1 or 2).

## 8. Support address  ->  `SUPPORT_EMAIL`
A real inbox someone reads within a day; it is shown in the footer.

---

## 9. Not built yet, and what each will need

**WhatsApp through Twilio** (on hold; provider confirmed). Twilio's own onboarding ([guided onboarding](https://www.twilio.com/docs/whatsapp/guided-onboarding), [key concepts](https://www.twilio.com/docs/whatsapp/key-concepts)):
1. Twilio account; keep the **Account SID** and **Auth Token** (will be `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`).
2. A **Meta Business portfolio** and **Business Verification** (documents about the company; the long pole, days to weeks).
3. **WhatsApp Sender**: Messaging > Senders > WhatsApp senders, register a phone number that is not already on WhatsApp; approve Twilio in Meta Business Manager; choose a display name that follows Meta's rules (a rejected name limits you to 250 business-started messages a day). Will be `TWILIO_WHATSAPP_FROM`.
4. **Templates**: Messaging > Senders > WhatsApp Templates; Meta reviews each. Free-form messages are allowed only inside 24 hours of the client's last message, otherwise only an approved template, so the quiet-quote follow-up must become a template.
5. A **webhook** URL for incoming messages: `https://app.yourdomain.com/...` (to be built), with Twilio's signature checked.
Cost: each message is billed, so it must show in the spend line.

**Dropbox** (future): `dropbox.com/developers/apps` > Create app > Scoped access > Full or App folder > permissions `files.metadata.read`, `files.content.read`; add the redirect address; copy App key and App secret.
**Box**: developer console > Create app > Custom App > User Authentication (OAuth 2.0); redirect address; read scopes; Client ID and Secret.
**Zoom**: Zoom App Marketplace > Develop > Build app > OAuth; scopes for cloud recordings and meetings (read); account-level approval; a published app needs Zoom's review.
**Google Meet transcripts**: Google Meet REST API (enable it in the same Google project); transcripts are written to the organiser's Drive, so they can also be read with the Drive scope already requested; needs a Workspace plan that records and transcribes.
**Microsoft Teams transcripts**: Graph `OnlineMeetingTranscript.Read.All` (delegated, admin consent) and the tenant's transcription policy; some tenants also need an application access policy.
**Google and Outlook contacts**: add `contacts.readonly` (Google People API) and `Contacts.Read` (Graph) to the same two apps.

---

## The order I would do it in
1. Domain, https, database, storage, `CREDENTIAL_KEY`, `OAUTH_REDIRECT_BASE_URL` (section 0). Run `npm run doctor`.
2. Google app in Testing with yourself and one pilot as test users (section 1). Connect your own Gmail. Start the Google verification paperwork now: it is the slowest thing on this page.
3. Microsoft app (section 2). Connect a personal account.
4. SMTP (section 5), then voice (section 6).
5. Credit and a cap on OpenRouter (section 3).
6. Meta Business Verification for WhatsApp (section 9) in the background, since it takes the longest.
