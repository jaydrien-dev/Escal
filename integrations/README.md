Session 13, 13A and 13B. Connections (`integration_connections`), email forwarding, Drive export/reference, OFF-flag stubs, and mailbox reading.

- `integrations.ts`: providers, connect, revoke, `callOut` (every outbound call goes through it with a `Net`).
- `net.ts`: the one real network client (timeouts, bounded retries, no secrets in errors) and the `NET_MODE=offline` allow-list.
- `secrets.ts`: sealed (AES-256-GCM, key from `CREDENTIAL_KEY`, tenant bound in) passwords and tokens. Revoke clears them.
- `oauth.ts`: Google and Microsoft authorisation code with PKCE; one-use `state` bound to tenant and admin.
- `imap.ts`: read-only IMAP client (EXAMINE, BODY.PEEK only; any other command is refused in code).
- `mailbox.ts`: connect, folders, pull (cursor per folder, de-duplicated by Message-ID), polling.
- `files.ts` (13B): `FileSource` and the Google and Microsoft adapters, connect (OAuth, read-only unless saving is ticked), picks, sync with versions, calendar events into memory, and approved writes.
