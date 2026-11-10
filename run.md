npm run demo
  - Open http://127.0.0.1:3000.
  - Sign in with demo@example.test and the password correct horse battery.
  - The admin account has MFA on, so the terminal prints an
    authenticator code. It refreshes every 30 seconds.Type the current one into the code field.
  - You'll land in the Inbox with one synthetic order-confirmation mismatch to approve, reject or edit. Then click through Chat, Business and Settings.

## Not yet tested by hand (5 Nov 2026)
- Mailbox functions (Session 13A) have NOT been tried by the founder yet. Automated tests and a local fake-server run pass, but no real mailbox, Gmail app password, Google or Microsoft sign-in has been used.
- To try: put `CREDENTIAL_KEY` (openssl rand -hex 32) in `.env`, run `npm run demo`, then Settings > Mailboxes. Use a throwaway Gmail account (2-step on, app password) holding only the synthetic files from `fixtures/synthetic/*.eml` (real addresses are refused until Stage B). Steps: connect with `imap.gmail.com` / 993, choose a folder, Pull now, drop in a new .eml and pull again, try Find older mail, then Revoke.
- Google/Microsoft buttons stay hidden until `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (and the Microsoft pair) and `OAUTH_REDIRECT_BASE_URL` are in `.env`.
