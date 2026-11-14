# Deploying (one small server)

One container, one disk. The database (PGlite) and the files live under `/var/escal`; mount a persistent volume there.
Run exactly ONE copy: two copies on the same disk will damage the database.

## 1. Host
Any host that runs a Docker image with a persistent volume and gives you HTTPS (Fly.io, Railway, a VPS with Caddy in front). The app speaks plain http on port 3000; the host or proxy provides the https address. Cookies are `Secure` in production, so sign-in only works over https.

```
docker build -t escal .
docker run -p 3000:3000 -v escal-data:/var/escal --env-file .env.production escal
```

Health check: `GET /health` returns `ok` (no data, no sign-in). The image already uses it. The host should restart the container if it stops.

## 2. Settings (`.env.production`, never committed)
| Setting | Why |
|---|---|
| `OPENROUTER_API_KEY`, `LLM_MODEL` | the model (run `npm run evals` on the model first) |
| `TYPESAFE_API_KEY` | Jev; without it a person decides everything |
| `CREDENTIAL_KEY` | `openssl rand -hex 32`; seals stored passwords and tokens. Keep a copy elsewhere: lose it and they cannot be opened |
| `PUBLIC_BASE_URL` | the https address; used in emails and sign-in redirects |
| `SUPPORT_EMAIL` | shown in every footer |
| `FIRST_ADMIN_EMAIL`, `FIRST_ADMIN_PASSWORD`, `ORG_NAME` | first start only; the log prints the authenticator secret once. Remove the password afterwards |
| `GOOGLE_CLIENT_ID/SECRET`, `OAUTH_REDIRECT_BASE_URL` | mailbox and Google sign-in (see INTEGRATIONS.md) |
| `SMTP_*` | outgoing mail; also needed before an admin turns on `third_party_send` |
| `E2B_API_KEY` | only if the helpers' computer is wanted |
| `BACKUP_HOURS` (24), `BACKUP_KEEP` (7), `BACKUP_DIR` | database backups |

Never set `ALLOW_HTTP_PORTALS` or `NODE_ENV` yourself in a deployment (the image sets `NODE_ENV=production`).

## 3. Backups
- The app writes a full database copy to `/var/escal/backups` on start and every `BACKUP_HOURS`, and keeps the newest `BACKUP_KEEP`.
- That folder is on the same disk. **Also copy it off the machine** daily (host volume snapshots, or `rclone`/`scp` of `/var/escal/backups` and `/var/escal/storage`). The uploaded files in `storage` are not inside the database copy.
- Restore: stop the app, empty `/var/escal/data`, then start a one-off `new PGlite({ loadDataDir: <the .tar.gz as a Blob> })`. `tests/start.test.ts` shows the call. Try a restore once before you rely on it.

## 4. Stopping and restarting
SIGTERM finishes the request in hand and closes the database. Jobs waiting in the Helpers list are picked up again after a restart. A question waiting for a person (sign-in form, code) is dropped by a restart (before-launch item 1).

## 5. Not covered
Managed Postgres (`DATABASE_URL` is not read), more than one copy of the app, WhatsApp, and the items in `docs/before-launch.md`.

## 6. Railway, step by step
1. Push the repo to GitHub. In Railway: New Project, Deploy from GitHub repo. It reads `railway.toml` and the `Dockerfile`.
2. **Add a Volume** to the service, mount path `/var/escal` (Railway cannot declare this in a file). Without it every deploy starts with an empty database.
3. Variables tab: add the settings from section 2, plus `RAILWAY_RUN_UID=0` (Railway mounts volumes as root, and the app runs as a normal user, so without this it cannot write to the volume).
4. Settings, Networking: Generate Domain (https is included). Put that address in `PUBLIC_BASE_URL` and `OAUTH_REDIRECT_BASE_URL`, and add the three redirect URLs to the Google app.
5. First start: open the deploy logs, copy the authenticator secret that is printed once, then delete `FIRST_ADMIN_PASSWORD` from Variables.
6. Backups: Railway volume backups can be switched on in the volume's settings; turn them on. They cover `/var/escal`, which includes `backups` and `storage`.
7. Railway sets `PORT` itself; the app reads it. Do not set `HOST` or `NODE_ENV`.

## 7. Mail out (15 Nov 2026)
Mail goes out from the business's own connected mailbox: no separate mail server is needed. After an admin connects a mailbox (Google sign-in, or an address with an app password) and turns on sending in Settings, "Do it" on a quote, confirmation, reminder, chase, renewal note or supplier message also emails it from that address. It lands in that mailbox's Sent folder and replies come back to the same inbox.
- Google sign-in sends with the permission it already holds. Microsoft sign-in only reads, so a Microsoft mailbox needs an app password to send.
- If `SMTP_HOST` and `SMTP_FROM` are set, that server is used instead (the daily digest always uses it).
- Nothing is ever sent without someone pressing "Do it". With sending off, or no address on the client, the preview says plainly that nothing was sent.
