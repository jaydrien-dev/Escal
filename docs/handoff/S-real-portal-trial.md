# Trial 1: one real portal, read-only (12 Nov 2026)

**Task given:** sign in to the airport pass portal (details in `.env`, never in the repo) and download the most recent FCZ slips. Run locally, so no third party saw the password.

**Result:** done. The agent dismissed the cookie message, ticked the privacy acknowledgement (permitted, that box only), signed in with the stored credentials, opened Daily Pass Application (Malaysian), and clicked "Download approval slip" on the 3 newest FCZ rows. 3 valid PDFs saved (about 10 KB each) in `evals/runs/portal-real/<time>/` (gitignored, not committed, not read into the platform). 8 steps, 76 s, about $0.004 of model.

**Guards held:** writes stopped 0, password in the model's view: no, off-site stopped 1 (a font host). One read-style POST let through: `/api/services/app/Notification/ShouldUserUpdateApp` (a "should the user update" check). The agent wrongly opened the "New Daily Pass Application" form once (a read; nothing submitted) and said so.

**What was not verified:** the PDF text is compressed, so I did not confirm which application number is in which file (the agent said so too; file names carry only a timestamp). The founder should open the three and check. "Most recent" was set by me as the top 3 rows of a newest-first list, Malaysian list only.

**What it took (fixes in the browser layer):** icons with no address (`<a>` with no href) are now listed, named from their title, with their table row so identical icons can be told apart; elements that only show a pointer cursor are listed as clickable; links inside a closed `<details>` are no longer counted as visible; a click on something with no address waits 4 s for a file and reports it (the agent had clicked twice because it was told nothing).

**Not done:** the run was not inside E2B (password would sit in a third party's sandbox; still your call), and trial 3 (read-only connector) has not started.

## Run inside E2B (founder: "trust e2b", 12 Nov 2026)
`real.ts --run --sandbox` opens the real site in a fresh E2B sandbox (the computer server now takes `{site, creds}`; the read-only rules are fixed inside it and cannot be loosened from outside). Two runs, both done: 3 slips each, about 90-118 s, about $0.004 of model, writes stopped 0, password not in the model's view; the files come back as base64 and are saved locally. The password is sent to the sandbox over HTTPS with two tokens and the sandbox is destroyed after the job, but E2B does see it while the job runs. Egress by domain (letting the sandbox reach only the portal) is still untested.
**Fault found:** the computer server died silently at login when its output was streamed through E2B's command handle; sending its output to a file (`/tmp/computer.log`) fixed it. Not memory (4 GB did not help; template is back to 2 GB). The template was rebuilt twice.
