# Handoff: Helpers tab, numbered workers, job lists (14 Nov 2026)

Founder asked for: one more tab for the helpers with a clean overview; each helper split into numbered workers (Research 1, 2, 3 ...); a task list per helper with priority; work that goes on when nobody is on the website; all of it shown on that page; the Inbox and chats stay clean and show a helper only when it matters.

## What was built
- **Fourth tab "Helpers"** (`web/helpers.ts`, route block in `web/tabs.ts`, data in `agents/overview.ts`). One line of status (working now, waiting in line, needs you, last background check, admins also see model calls today against the ceiling). One card per helper: state (Ready, Working, Needs you, Paused), its numbered workers and what each is on, its waiting list in order, what it finished recently (with sources), what it does on its own (the standing checks, with on/off for admins), "Give it a job", and admin "Manage" (worker count 1 to 5, pause/resume). Folded where it is not needed.
- **Numbered workers** (`claimWorker`, `workersOf` in `agents/team.ts`): a job gets the lowest free worker number of its helper when picked up; a helper never runs more jobs than it has workers; the number stays on the finished job. Claims are serialised per business. A claim left by a crash or restart is released on the next pass. Handed-over jobs take a free worker if there is one, otherwise run unnumbered (their parent is waiting) and are shown as extra.
- **Priority** (`agent_tasks.priority`): urgent, normal, whenever. The scheduler takes waiting jobs by priority then age. Any member adds a job to a helper's list; the person who asked or an admin can move or remove a waiting job (audited). A job that started cannot be moved.
- **Background work**: the server's one-minute pass already ran with no one logged in. What is new: it takes the lists in priority order with workers, and the page shows when it last visited (`beat`). The things built earlier today (chase, repeat, renewals, month pack) run in the same pass. This needs the server process to be running; a stopped server does nothing, and the page says "not yet since the server started" until the next pass.
- **Cleaner Inbox**: the "look for things to chase" button no longer sits at the bottom of the Inbox; it is in the Sales card ("Give it a job" fold). Results of jobs added from the page are kept on the page and shown in the Inbox "while you were away" strip.
- Schema: `agent_tasks.priority`, `worker`, `started_at` (schema, migration, dal). Settings: `settings.workers` per helper. New caps in `config/asks.ts`: DEFAULT_WORKERS 2, MAX_WORKERS 5, MAX_PARALLEL_JOBS 8 (was 4).

## Tested
`tests/helperstab.test.ts` (6): two workers run two jobs side by side most urgent first and the third waits; worker count limits and permissions and audit; priority and removal rules; a job added from the page is run by the background pass with no session and its answer is kept; a failed job shows as Needs you, a paused helper takes nothing, another business never appears; the page, the fourth tab, admin-only controls, adding and reordering. Existing team, discipline, pause and task tests still pass.

## Not tested / not built
- No browser look at the new page on a phone; the layout reuses existing classes and the tab bar is flex, so four tabs fit, but it was not viewed.
- The page does not refresh by itself (no live zone, on purpose: a live swap would wipe a half-typed job). Reload to see changes.
- Jobs are picked up by the one-minute pass, so a job added from the page starts within about a minute.
- DONE (founder said remove it): the Business page no longer repeats the helpers; it links to the Helpers tab. The old /business/agents and /business/loops routes still answer, for old links.
- Results of page jobs are not pushed anywhere (no push service); they are on the page and in the away strip.
- Worker count is per helper; there is no per-worker pause.
- A helper's reply to a question it asked a person (ask_person) is still answered in a chat, not on this page.

## Questions for the founder
1. Default 2 workers per helper and at most 8 jobs at once: right starting numbers? More workers do not raise the daily model-call ceiling, they only use it faster.
2. DONE: the Helpers tab shows a number when a helper has a job that did not finish (not for jobs a person removed); duplicates with the Inbox alert are fine.
