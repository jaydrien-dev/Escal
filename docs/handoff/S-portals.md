# Portals: helpers get the machine agent (13 Nov 2026)

**What was built.** A helper can now use a website the business logs in to (a "portal") through a temporary cloud computer, read-only, and a job that worked can be recorded and replayed with no model.

- **Portals** (`portals/portals.ts`, Settings > "Sites with a login", `web/portals.ts`). Admin-only. A portal has a name, an https sign-in address, a username and a password. The password is sealed with the same machinery as mailbox passwords (`connection_secrets`, `CREDENTIAL_KEY`, bound to the organisation); it is never shown again and never written to the audit log (tested). Portals are paused/resumed/retired, never deleted. The whole feature is behind the new flag `machine_portals`, OFF by default, with a plain warning that the login is typed inside a computer run by another company (E2B) and the page text is read by the model provider.
- **Jobs** (`portals/runner.ts`). A helper names the portal and a goal; the platform starts a fresh E2B computer (`portals/e2b.ts`), signs in, and either replays an approved recipe or lets the model drive (step budget, repeat warning, "ask a person"). The browser layer stops every write. Downloaded files are stored as ordinary documents (`ingest`), each with an audit entry whose source is the run, and go the normal way. Model calls count against the daily ceiling (`usage.ts` now includes `portal_runs`); a recipe replay needs none, so it can still run at the ceiling. The pause-everything switch and a paused portal stop a job before any computer starts.
- **Helper tools** (`agents/team.ts`). `list_portals` and `use_portal`, given to the Builder, Sales and Admin helpers (not Research, Secretary or Marketing). Handed in as `TeamDeps.portals` like `read_page`, so nothing in `agents/` imports a connector. Wired in `web/server.ts` only when `E2B_API_KEY` is set. The result carries `[portal_run:..]` and `[source_document:..]` refs a helper can cite, plus the text of the files (PDF text exact, pictures through the vision reader, marked).
- **Code hand-over** (`portals/handover.ts`, Inbox). When a site wants a one-time code the run opens a request; it shows at the top of the Inbox for any member, who types the code (or "Not now"). The code goes straight to the waiting run in memory and the platform types it; it is never stored, audited or shown to the model (tested). Ten minutes to answer, then it expires and the run says so.
- **Recipes** (`portals/recipes.ts`). A successful model run proposes a recipe: its working steps, each stored by what was used (kind + words + which of its kind; the row text of table icons is ignored), not by position. An admin approves it in Settings; until then it is never used. Replay needs no model; if a step cannot be found (the site changed) it stops, says which, the failure is counted, and the model takes over on a fresh computer; two failures in a row mark it broken; an admin can approve it again. No second recipe is proposed for the same goal.

**Tested (no model, no spend):** admin-only add, https-only, sealed password, cross-organisation isolation; off until switched on; paused portal and pause-all stop a job before a computer starts; a full job on a local browser with a scripted driver: file stored with its source, run counted, recipe proposed and not used until approved, replay with no model (`how = recipe`, 0 model calls), site changes (layout v2), fallback to the model (`model_after_recipe`), second failure marks it broken; the daily ceiling; the code hand-over (any member, wrong format, double answer, decline, time-out, nothing stored); recipe cleaning and matching by the nth of its kind; helper tool lists. `tests/portals.test.ts` (7 tests); `team`, `flags`, `capabilities` tests updated for the two new tools and the new flag.

**Not tested:** a real E2B run through `portals/e2b.ts` end to end from the platform (the same code ran in the earlier trials; the platform path is the new part), a model-driven job from a helper chat, and the Settings/Inbox pages in a browser (type-checked and linted; no screenshot). Real documents from a real portal enter the document pipeline, which is for synthetic data until the Stage B gates (spec 17.2): do not turn `machine_portals` on with a real organisation before then.

**Decisions.** The machine-agent code still lives in `evals/portal/` and `portals/` imports it from there (move it to a proper folder when the shape settles). `e2b` and `playwright-core` moved from dev to normal dependencies. The E2B template was rebuilt (the computer now accepts extra sign-in origins).

**Questions for the founder.**
1. Who may add a portal and approve its recipes: admins only (built), or also the member who uses it?
2. Should a recipe be allowed to run on a schedule (for example every Monday) with no helper asking? Not built; it would be a standing order (future ideas).
3. The code request waits 10 minutes in the server's memory, so a restart loses it. Is that acceptable for now?
4. Recipes keep typed text exactly (a search word, a date). Dates that should move ("last week") need a parameter; not built.


## Round 2 (13 Nov 2026): any site from a chat, sign-in by form, parameters

**Founder's answers.** Any member may add a portal and approve its recipes (pause/resume too; retiring and the on/off switch stay with admins). Scheduled recipes: future idea. A question that waits in memory is fine for now but must survive a restart at launch: `docs/before-launch.md` #1. Date parameters: built.

**Any website, typed in a chat.** `use_site {url, goal}` (Builder, Sales, Admin). The site becomes a portal named after its host (no login yet); a read-only job runs. If the site asks for a sign-in the agent uses `need_login` on the page: the platform reads the boxes (labels, which are secret, drop-downs), puts a **form card** in the chat, types what the person enters itself, and blanks it out of everything the model is shown. If they ticked "remember" and the site accepted it (the sign-in boxes disappeared), the details are saved sealed on the portal and used next time; recipes that sign in are only used when a login is stored. Sign-ins with extra boxes (a company code, a drop-down) are supported by label.

**The form card** (`chat/forms.ts`, `web/formcard.ts`). One mechanism for any question a helper has: sign-in, one-time code, dates, a choice. A compact card over the bottom of the chat (not the whole page), body scrolls, "remember" bottom-left, "Done" bottom-right, "Not now" at the top. **Chat only, never the Inbox** (founder). A job with no chat cannot ask and says so. Nothing typed is ever stored (database, audit, messages); secret fields are never prefilled. The old code-only Inbox box is gone: a code is a form with one field. Proposals for more card shapes: `docs/ui-patterns.md`.

**Recipe parameters.** Dates typed in a run become placeholders (`{date1}`, in the format the site wants). A later run passes `{"range":"last week"}` (also today, yesterday, this/last week, this/last month, last 7/30 days) or dates in any common format; anything missing is asked in the chat as date pickers.

**Tested:** 10 tests in `tests/portals.test.ts`, including a full sign-in by form on a local browser (the password never in any prompt, audit entry or form record; saved sealed; used silently the second time), the form checks and expiry, the card's layout, and all the date words. `team`, `flags`, `migrations`, `tenancy`, `web`, `web12`, `live`, `release`, `capabilities`, `portal` suites pass. Lint clean.

**Not tested:** the card in a real browser (no screenshot taken; type-checked and string-tested), a helper starting `use_site` from a live chat (needs model credit), a real E2B run from the platform, the live-update of the card while someone is typing in it.

## Round 3 (13 Nov 2026): everything that could be tested was tested

**Run for real (E2B computer, real model, public practice sites; `tests/portals-e2e.test.ts`, off unless `E2E=1`):**
- An unseen site (a public bookshop practice site): the model explored it and answered correctly, the platform proposed a recipe, once approved the same job replayed on a fresh computer with 0 model calls and handed back the page it ended on.
- A PDF on a public site: downloaded, stored as a document, read exactly from its text layer (free).
- A site with a sign-in (a public practice login): the form appeared, the details were typed by the platform, the site accepted them, they were saved sealed; the password was in no audit entry.
- A helper in a chat told to use a site: the real model picked `use_site`, the job ran, the report cited the run and said honestly that the figure came from a live read, not the business records.
- The full scenario suite again in E2B: 68 situations, 67 then 68 of 68 (the one miss was a broken scorer: a backspace character in a regex, the logged trap).
- The form card in a real browser on a phone and a desktop (`tests/formcard-ui.test.ts`, screenshots looked at): found and fixed two real defects (the card was clipped at the top on a phone; "Done" wrapped onto two lines); what a person types survives a live update.

**Found and fixed by testing:** a sign-in form that posts to an address of its own was blocked as a "write" (now passes only when the form has exactly one password box or carries a password the platform typed; a change-password form is still stopped); the guard once deadlocked asking the page about its forms mid-navigation (now read beforehand); a tiny PDF went to the paid vision reader because the text-layer threshold was 30 characters (now 5); a recipe for a job that only reads a page was useless because replay returned no page text (now returns it), and one-step jobs can be recipes; a test with a weak assertion that passed for the wrong reason; two browser tests that timed out under full-suite load (more headroom).

**Cannot be tested here, and why:**
- Scanned PDFs and pictures through the vision reader end to end after the changes: the OpenRouter balance is about $0.23 and that call is refused (HTTP 402). They passed before the balance ran down.
- A real login to a real business portal through the platform path: you agreed the real portal's files stay out of the platform, so I did not.
- CAPTCHAs, sites that block cloud computers, and sites behind a one-time code on a real phone: no safe public target.
- Anything that waits longer than the 10-minute window, or survives a server restart (not built; docs/before-launch.md #1).
- The whole thing from a real chat message through Jev routing: needs Jev configured and model credit; the helper-in-a-chat run above starts one step later (the helper task).
- Many people using it at once, a long-running soak, and sandbox cost per job in money.

**Test status at commit:** type-check and lint clean. The last complete full-suite run (before these last edits) was 578 of 580, the two misses being browser tests that timed out under load, since given more headroom and passing alone. After the last edits the full suite was started again but stopped because the machine ran out of memory; the suites touching the changes (`portals`, `portal`, `formcard-ui`, `team`, `flags`, `capabilities`, `migrations`, `tenancy`, `web`, `web12`, `live`, `release`) pass when run on their own. Run `npm run check` on a quiet machine to confirm.
