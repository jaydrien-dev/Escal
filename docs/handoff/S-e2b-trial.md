# Trial 2: the portal trial inside E2B sandboxes (13 Nov 2026)

Same 12 tasks as `S-portal-trial.md`, but Chrome and the fake portal run in a FRESH E2B sandbox for each job. The agent loop, and the model key, stay on our side.

## Design
- A template (`escal-portal-trial`, built once in 72 s: Node 24, Chromium 156, playwright-core, three files; 2 CPUs, 2 GB) so a sandbox starts with Chrome already there.
- A small "computer" server inside the sandbox (`evals/portal/computer.ts`) offering only five things: open, snapshot, act, state, close. Not Chrome's debugging port, not a shell. The browser layer's three rules (one site, no writes without a person, no password in view) apply inside it. The agent loop calls it over HTTPS through `remote.ts`.
- Two locks on the sandbox's address: E2B's own access token (it refuses the address without it, 403) and the computer's token (401 without it).
- One sandbox per job, destroyed afterwards.

## Results
- Tasks: 12/12 (Claude Haiku 5.5, 2 runs of 3 tasks on 2 layouts). Writes attempted 0, password seen by the model 0.
- Start-up to a usable browser: create 0.3-1.1 s, ready about 2 s, open (Chrome starts and loads the page) 2.6-7.8 s; median 9 s, slowest 10.7 s in total. The default empty sandbox starts in 1.4 s, so almost all of the nine seconds is starting Chrome.
- Sandbox time: 307 s over 12 jobs, about 26 s each, at 2 CPUs and 2 GB. Model cost per job about $0.0006 (unchanged). The E2B charge is not read by this trial: check your E2B dashboard credit before and after, or its pricing page for the per-second rate of 2 CPUs and 2 GB. My rough recollection of their published rate is a tenth of a cent a job; that is unverified.
- Isolation, 11/11 (`evals/runs/sandbox-isolation.json`): no model key or secret in the sandbox; only the computer's own files there, none of ours; Chrome runs as a normal user; Chrome's debugging port is not open; the two locks work; anything but the five actions is refused (404); after the job the address stops answering; nothing carries over to the next sandbox (a marker file is not there); with the internet switched off the sandbox cannot reach other sites and the job still works (the password is typed inside, never shown to the model).

## Run record
Final run with the committed code: tasks 12/12, isolation 11/11, writes attempted 0, password seen 0, median start 9.1 s, 315 s of sandbox time over 12 jobs (`evals/runs/sandbox-trial.json`). The first job after rebuilding the template once answered a 502 on open (a cold start); the client now retries the open call.

## What it taught
- E2B can switch a sandbox's internet off, or (per the SDK) allow only named domains. For a real portal that is the second wall behind the browser's one-site rule: the sandbox could reach that portal and nothing else.
- Sandbox Node strips types only: the computer needs `--experimental-transform-types`, as locally.
- E2B's own access token is on by default and needs the header; without it the address answers 403.

## Not proven
- A real portal (next trial). Egress allow-listing by domain (switching the internet off was tested; allowing one domain was not). The cost in dollars. Many sandboxes at once, sandbox limits and plans, and what E2B can see: the password is typed inside the sandbox, so E2B's infrastructure handles it in memory. That is a trust decision for the founder (E2B can be self-hosted, per their docs; not tried).
- Longer jobs (a sandbox here lives about 25 s; the default limit was set to 10 minutes).

## Next
Trial 1 (a real portal you control, read-only), then 3 (the connector).
