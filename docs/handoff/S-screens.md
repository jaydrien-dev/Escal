# Helper screens and easy take-over (15 Nov 2026)

**Founder:** wants the helpers' work to be watchable ("the wow effect"): small screens on the Helpers page, and in every chat a large screen with tabs, in layouts the person picks, with a cursor that carries the helper's name. Take-over must be easy: click the screen, "Take over?", yes, and the person carries on from exactly where the helper stopped. No recording yet. Kubernetes is a future thing.

**Answers given in the discussion.**
- **Why not a full desktop stream (option C):** it would give a person a whole desktop that sits outside the browser guard (one site, writes stopped, passwords hidden), which are enforced in the browser layer; it needs a new machine image with a screen, a window manager and a VNC server; it costs more bandwidth and shows things we do not need. The guarded browser plus our own take-over input keeps every rule where it is. Revisit only if helpers start using desktop programs.
- **Labelled cursor: yes**, drawn from the helper's real actions (it never invents movement); captions never carry typed text.

**What was built.**
- `portals/screens.ts`: a registry of running screens per organisation (a browser screen, or a terminal for the computer). Pictures are made only while someone asks (several viewers share one a few times a second) and are never stored. Visibility: this organisation only; **admins only** for a screen that could show a signed-in site or a handed-over document (a screen flips to admins-only when a sign-in is typed). A screen you may not see answers exactly like one that is not there.
- **Take over:** `takeOver` asks; the helper stops at the end of its step (`stepGate`, called at the top of every step in `runAgent`), and only then are the person's hands let in (`activate` switches on the machine's take-over flag; before that the helper's own writes stay stopped). One driver at a time. The browser is exactly as the helper left it, and the helper, on resuming, is told "a person took over (N clicks and keys), the page is as they left it, look again". Ends by itself after 3 minutes of quiet or 5 minutes in all (the machine has a clock of its own), on Stop, and when the job ends. Audited: `screen.takeover_started` and `screen.takeover_ended` (count of clicks and keys, how it ended; **what the person types is never recorded**).
- `evals/portal/agent.ts`: new `beforeStep` and `onAction` hooks. `evals/portal/browser.ts`: each listed element carries `at` (its middle in the window, for the cursor; never shown to the model).
- `web/screenview.ts` (one fixed script, allowed by its hash; the page also allows `img-src data:` for it): a small tile on the Helpers page under the helper that is working (a screen started by a person shows under "Live screens"); the page reloads itself when the set of screens changes; a screen on its own page (`/screens/:id`); in every chat a panel with layouts **Off (default) / Side / Top / Wide**, tabs when more than one helper has a screen, the newest spotlighted unless a tab was picked. The chosen layout is remembered in the browser. While the layout is Off or the tab is hidden nothing is fetched. On a phone the screen sits above the chat. Click the picture: "Take over from Research?" Yes: "The helper is finishing its step", then a blue ring, a box to type in, Enter/Tab/Backspace, scroll, and Hand back.
- Routes: `GET /screens`, `/screens/:id`, `/screens/:id/frame?after=N`, `POST /screens/:id/takeover`, `POST /screens/:id/input`.
- A computer job shows a **terminal** (what it ran and what came back, after each step); no take-over for it (there is no page to drive).
- Kubernetes added to `docs/future-ideas.md`.

**Tested.** `tests/screens.test.ts` (5 tests, a script for a machine): who may watch (other organisation, employee vs admin-only, hidden looks like missing), the take-over order (helper stops first, hands go in after, one driver, nothing typed recorded, note to the helper, audit), automatic endings (quiet, too long, Stop, job ends, helper waiting for an answer), cursor events and captions, terminal, routes and pages, CSP hash. `tests/screens-ui.test.ts` (**a real browser** and a real browser as the helper on the invented awkward site): off by default and nothing fetched, Side/Top/Wide/phone layouts, the cursor with the name at the right place, tabs and terminal, click → "Take over from Research?" → the helper stops → a real click on the picture reaches the helper's page → typing → Hand back → the helper is told and drives alone again, the Helpers tile and the screen page, "finished" when the job ends. I looked at the screenshots (`SHOT_DIR`, `screens-*.png`) and fixed what they showed (wrapping buttons, a broken-image icon, the empty message).

**Not tested / not done (said plainly).**
- **Nothing was run on a real E2B machine.** The cursor needs each element's position, which the machine reports only after its image is rebuilt (`at` is new in `evals/portal/browser.ts`). Until then the pictures, captions and take-over work, but the cursor does not appear (no position, nothing invented). Rebuild the template, then run `tests/portals-e2e.test.ts` and watch one real job.
- **Smoothness:** pictures are fetched a few times a second (about 1.5 per second, 3 while driving), not streamed. A smoother stream (the browser pushing frames) needs the machine image rebuilt too; see future ideas.
- **What a person submits while driving** passes (as it always did in the take-over: a person acting is the approval) and the machine lists it, but that list is not yet copied into the audit entry. Only the count of clicks and keys is audited.
- A password box shows as dots in a picture (the browser's own behaviour); not separately tested. A person typing a password while driving is not recorded, but is visible in the picture to anyone watching that screen (admins only for a signed-in site).
- Take over a recipe replay: not offered (only while the helper works by its model).
- Real cost of watching (bandwidth, extra machine calls): not measured.

**Decisions.** One fixed script (not a framework); polling, not push; layouts remembered in the browser, not the database; take-over limited to browser screens; admins only for anything that could be signed in.

**Questions for the founder.**
1. Rebuild the machine image now (needed for the cursor and a smoother stream)? It spends E2B build time and one real test job.
2. Should an employee be allowed to take over a public-site screen, as built, or admins only?
3. Five minutes is the longest take-over (the machine lives ten minutes in all). Is that right?

---

## Update, later on 15 Nov 2026: the real E2B desktop machine, a 30 fps stream, privacy off

**Founder asked for:** a real E2B machine; the E2B stream at 30 fps or better; the desktop image (option C); every employee able to take over any screen; the screen privacy off while testing.

**Built.**
- **Image `escal-desktop`** (`evals/portal/template.ts desktop`, built on the founder's E2B account in about 70 s): Node 24, Chromium, Xvfb (a 1280x800 screen), openbox (a plain window manager), ffmpeg, and the computer's three files. `RemoteComputer.start(..., { desktop: true })` starts the screen, waits for it, starts the window manager, then the computer with `DISPLAY` set; Chrome then opens as a real window on it (`Session.open` with `display`). `E2B_DESKTOP=0` falls back to the older hidden-window machine.
- **The stream:** the machine's server has `GET /stream` (token needed, up to 4 viewers): ffmpeg `x11grab` at 30 fps, cut into pictures and sent as `multipart/x-mixed-replace`; a slow viewer misses pictures instead of making a queue; it stops 5 s after the last viewer leaves. Our server passes it to a signed-in viewer after the usual checks (`GET /screens/:id/stream`; the browser never gets a machine address). The chat's large screen is a plain `<img>` on that stream; while it streams, the page asks only for events (the cursor, captions) without a picture. A hidden tab or a layout set to Off closes the stream. Tiles on the Helpers tab still use a still picture every 2 s (a stream per tile would cost 30 pictures a second each).
- **Cursor position:** every listed element carries `at` (its middle in the window); a safety net corrects for Chrome's tab and address bars if they show (they do: see below), both for the cursor and for a viewer's click.
- **Privacy off:** `rules.adminOnlyScreens = false` in `portals/screens.ts`: every member sees and may take over any screen. Tested both ways. Before-launch items 21 and 22. The AI never seeing a stored password is a different rule and is unchanged.

**Measured on a real E2B machine (`tests/screens-e2b.test.ts`, off unless `E2E=1`):** the machine's own stream **30.4 to 30.8 pictures a second** (183 in 6 s), the same stream through our server **30.1 to 30.3**, about 28 to 31 KB a picture (roughly 0.9 MB a second per viewer), the machine ready in 21 to 25 s from nothing. In a real browser the chat page switched to the stream and drew "Research" with its cursor on the right box (screenshot `screens-real-stream.png`). A real click through our take-over route reached the real page on the real machine (`captcha-click`); the helper was told on resuming. The existing real-model test (`tests/portals-e2e.test.ts`, an unseen public site, then the recipe replayed on a fresh machine) also passes on the desktop image.

**Bugs the real machine found:** the helper could resume before the machine's take-over flag was switched off, and miss its note (the fake machine in the unit tests answers instantly); Chrome did not go full screen without a window manager (so positions were shifted by the toolbar); the machine's own pointer showed in the stream. All fixed.

**Still true.**
- Chrome shows its tab strip and address bar in the picture (kept: a viewer can see which site the helper is on). A viewer's click on those bars is refused (only the page can be driven).
- The pictures are motion JPEG, not video: simple and runs anywhere, but heavier than H.264 (about 0.9 MB a second).
- The older template `escal-portal-trial` was not rebuilt, so with `E2B_DESKTOP=0` there is no cursor position.
- Each viewer opens its own stream (up to 4 per machine). Cost of watching in money: not measured.
- Take-over still ends after 5 minutes in all (3 quiet) because the machine lives 10 minutes; both are in `limits` (`portals/screens.ts`) and the machine's lifetime is in `evals/portal/remote.ts`.

**Machine life (later the same day).** Was a fixed 10 minutes per machine (one machine per job; not per person or day). Now 15 minutes from the last sign of use, renewed by each step of work, each viewer and each click of a person driving (at most once a minute), never past 60 minutes in all. Take-over now ends after 5 quiet minutes or 45 in all. The daily computer-minutes cap default is 240 (was 60): `DAILY_COMPUTER_MINUTES` in `config/asks.ts`, changeable in Settings. Checked on a real machine: 15 minutes left at the start and 15 again after 65 s and a renewal. Not tested: a job or take-over actually running 30+ minutes; the separate helpers' computer (`escal-workspace`) still lives a fixed 20 minutes.

---

## Update, 15 Nov 2026 (evening): Home tab, always-on panel, and what watching a real run showed

**Home.** The chat's panel is always there (no Off). Its first tab, Home, shows the six helpers (what each does, three starter phrases each that go into the message box with the blank part selected), a note while a helper is working but has no screen yet, and three plain facts (Approval: Ask first; Sending: On/Off; Today: n of limit AI calls, admins only). A screen that starts is switched to by itself (the newest); when it ends its tab stays, marked done, with its last picture, for about 25 seconds, then Home returns; Home is always one tap away.

**The flicker, found by watching** (`tests/screen-watch-e2e.test.ts`, `E2E=1`: a real browser on the chat page, a real helper on a real machine, sampled five times a second). Three causes: (1) when a job ended the machine was destroyed, the stream broke, and the page took that for a failure and fell back to a still picture every 0.7 s for every later screen; (2) the first stream picture took about a second after the screen opened, and short jobs were nearly over; (3) a browser drops a stream image when the stream ends, so a finished screen went blank. Fixed: the fallback is per screen and only if no picture ever arrived; the machine starts capturing when it opens (the image `escal-desktop` was rebuilt); the server keeps one last picture of each ended screen for a minute (memory only) and the page shows it. After the fix the first picture arrives within about 1.8 s and the picture stays up between jobs.

**Said plainly.** Each `use_site` job is its own machine, so a helper that visits several sites in turn shows a new screen each time, with a boot of about 10 to 20 s between them (the last picture stays meanwhile). Reusing one machine for several site jobs in a task would remove that; not built. The stream moves as fast as the page does: a still page is a still picture. The Home phrases are English only (ms and zh marked TODO-TRANSLATE).

---

## Update, 15 Nov 2026 (night): one screen per helper task

**Founder:** five tabs for five pages, the image slow to load, still looks like a static image.

**Cause, from watching real runs.** Each site job booted its own machine (sandbox create 2 to 19 s, server 2.5 s, Chrome and page 6 to 10 s) and opened its own screen; and a helper often asks for several site jobs in ONE turn, which run at the same moment.

**Built.** `portals/pool.ts`: a helper task keeps one browser machine; its site jobs run one at a time (`oneAtATime`, used by `portalService.run`) and the next job takes the kept machine (`takeHeld`), which goes to the new site (`Session.setSite` resets the one-site rules, clears cookies, downloads and stopped requests; `POST /navigate` in the machine; `RemoteComputer.navigate`). The screen keeps the first job's id, its tab title and Stop follow the job running now (`setScreenRun`, `currentRun`). The machine is let go when the task ends (`PortalService.release`, called from `end()` in `agents/team.ts`), after 2 quiet minutes, or when a job fails or is stopped; only a machine that can switch sites is kept. Machine seconds are counted once across the jobs. Image: Chrome's caches are warmed at build (a warm machine is ready in about 12 s, was about 18). The page: a Live badge while a screen runs, captions name the page it goes to (the path only), a 'reading the page' line when the helper has been quiet for 2.5 s, and 'opening a browser, about 15 seconds' during boot.

**Measured on a real run** (`tests/screen-watch-e2e.test.ts`): one screen for the whole multi-page job, a continuous stream for 50+ seconds, about 20 distinct pictures as pages changed, only Home plus one tab.

**Said plainly.** The first screen of a task still waits for a boot (about 12 to 20 s); starting the machine while the model is still deciding would cut about 6 s and is not built. Many jobs move between pages by address, not by clicking, so there is often no cursor (it needs an element to point at); the caption and the Live badge carry the motion then. `tests/pool.test.ts` covers the pool with a scripted machine (reuse, queueing, counting, release, idle release); the real runs are the e2e files (off unless `E2E=1`).

---

## Update, 15 Nov 2026 (later): a shorter wait for the first screen

**Founder:** 12 seconds is too long.

**Measured (warm machine).** Sandbox create about 1.2 s, the machine's server ready about 2.5 s, Chrome up about 5.5 s: about 10.5 s for a blank browser; then a site opens on it in 0.6 s. The old way (open the site at start) was 12 s.

**Built.** (1) A Research task starts a blank browser as soon as it starts, while the model is still deciding (5 to 10 s); its first site job takes it (waits if still starting), the screen opens then, and the site loads in under a second. Unused for a minute it is let go and its minutes are shown (a line in Runs, counted in the daily computer minutes). Only when sites are on, not paused and under the daily limits. (2) The machine's server is compiled once at image build (it saved less than hoped: the 2.5 s is mostly the machine's network coming up, not compiling). Message to screen on the real server: about 15 s (was 21 to 24).

**Option 4, checked on the founder's E2B account:** pause and resume are allowed (pause 2.2 s, resume 0.4 to 0.9 s) and a paused machine keeps its RUNNING programs (same process id afterwards); a snapshot of a running machine starts a new machine in 0.8 s with the programs still running. So a snapshot of a machine that has already booted, with Chrome open, could start every browser in about 1 s with no idle cost (a snapshot costs storage only). **Not built.** To do: make the snapshot (a script), keep its id, start from it, give the server a fresh token on start (the snapshot carries the first one), rebuild it whenever the image changes. Expected message to screen: about 5 to 8 s.

---

## Update, 15 Nov 2026 (night): browsers start from a snapshot

**Built** (option 4 after it was checked: pause, resume and snapshots are allowed on the founder's E2B account and keep running programs). `portals/snapshot.ts` makes an E2B snapshot of a machine whose server and Chrome are already up (a blank browser); a new machine from it is up in about 1.5 s and re-keyed in about 1.5 s more, then `/navigate` opens the site in 0.6 s. Used by `e2bMachine.start` and `warm` (and so by the prewarm); falls back to the ordinary start on any failure. Safeguards: a fresh token on every start (`/rekey`; the snapshot's first token is refused afterwards, tested on a real machine); only a snapshot made from the current machine code (a fingerprint of the files is baked into the image at build and compared when the snapshot is made; a stale image is refused with a message to run `npm run build-image`); made again by itself, in the background, when missing or stale; `E2B_SNAPSHOT=0` turns it off.

**Two bugs the real machine found.** (1) The snapshot was made from an image built before `/rekey` existed (the machine answered 404): fixed by the fingerprint check. (2) The first request to a machine that has just come back can hang ten seconds on a connection that never completes: a request given up on after a second may still arrive and change the token, and every retry was then refused with 401 (and after 14 s the ordinary start ran, so the job took 25 to 30 s). Fixed: short timeouts, and after a failure a check with the new token. Six real starts in a row: 2.2 to 3.6 s.

**Measured on the real server** (`tests/chat-e2e.test.ts`, `tests/screen-watch-e2e.test.ts`, `tests/snapshot-e2e.test.ts`, all `E2E=1`): message to screen 6 to 9 s (this morning 21 to 24 s); one screen for a 70 s multi-page job, with a stream, the cursor and captions. One run took 238 s end to end for a reason I did not find (the model or E2B; the screen opened at 6 s as usual); not reproduced in the other runs.

**Said plainly.** The snapshot keeps a stored token and an id on this machine (`.warm-snapshot.json`); a snapshot costs E2B storage; the first snapshot after an image change takes about 17 s in the background, during which starts use the ordinary path. What is left of the wait is the model deciding, which a browser cannot shorten.

---

## Correction, 16 Nov 2026 (just after midnight): the screen was blank, and I had said it worked

**Founder:** "it's just stuck, not even 30 fps like you said, just 1" (a screenshot of a blank `about:blank` window while the helper was reading pages).

**What was true and what was not.** The helper's browser worked (the page loaded, the text was read), and the stream really did send about 30 frames a second. But the picture on the stream was Chrome's blank first window, covering the window the page was in. My checks counted frames and read the page text; none of them looked at what the screen showed, so I reported 30 fps working when the screen was a still blank window. That is on me.

**Causes** (found by saving pictures of the stream and trying fixes, not by guessing): (1) with a screen the browser opened a second window in a new context and left Chrome's own blank first window open, on top of it at times (it was also possible on ordinary machines, less often); (2) `--kiosk` raced with the window manager and sometimes left a white full-screen window; (3) after a snapshot restore Chrome's drawing sometimes stalled. Not the cause (tested and ruled out): the video capture (restarting it changed nothing), the window manager and the X display server (restarting them changed nothing).

**Fixed.** One window (a persistent context); no `--kiosk`; after a snapshot start Chrome is started again (about 1.5 s) and each `/navigate` brings the window to the front. **Measured on real machines, looking at the screen's last picture:** before the fix 7 of 10 snapshot starts showed a blank window; after, 0 of 14 and 6 of 6 (the permanent test now fails if the last picture is under 50 KB). A machine is ready in 4.9 to 6.8 s from nothing (ordinary start 11 to 12 s); message to screen about 6 s; the screen-watch run had 0 blank-looking pictures in 229 samples.

**Still true.** A few starts show a white frame for a second or two before the page paints; a helper that mostly reads one page (or uses the computer) gives a screen that barely changes, because the page barely changes; the cursor needs a click on an element.

---

## Update, 16 Nov 2026: a live screen, not a broadcast

**Founder:** a live screen, the screen itself, so taking over is smooth and fast.

**Built.** (1) The page draws the machine's pictures on a canvas from one WebSocket and sends the person's mouse (moves merged to one per frame, down, up, either button), wheel, keys (down and up, so holding and combinations work) and pasted text straight back; clicking the screen takes control at once, no question; a slim bar with Hand back shows while driving; the page shows a Live badge and the hint "Click the screen to take control". (2) The helper side: `beforeAct` drops an action decided before a person took over (it would act on a page that has changed) and the helper looks again after hand-back; `onActing` lets a person who takes over during an action in at the moment it ends; a kept machine between jobs can be used by a person, and a new job waits (`untilFree`) until they have handed back. (3) One link from our server to the machine per screen, shared by everyone watching, closed with the last viewer. (4) The machine: a WebSocket `/live` (token), pictures out, input in, done one after another through Playwright (`Session.liveInput`: only while taken over); the video capture is not frozen into the snapshot (it caught up in a burst after the restore) and starts when someone watches. (5) Chrome on the machine: no save-password bubble, no sandbox-flag bar, no smooth-scroll animation.

**Measured on a real machine** (`tests/live-e2e.test.ts`, `E2E=1`): 30 pictures a second; the last picture is the page (91 KB, not a blank window); a scroll shows on screen in 304 to 475 ms (median about 350 to 420), a click on a link in about 350 to 420 ms including the new page; the raw round trip to the machine from this computer is about 200 ms at best, so about half of what a person feels is distance (E2B's machines are far from Malaysia), the rest is the machine's capture, encode and render. Through our server and a real browser (`tests/screens-e2b.test.ts`): a real click on the canvas reached the page on the machine in about 600 to 900 ms (it includes the test's 50 ms polling). Locally with no network (`tests/screens-ui.test.ts`, a real Chrome as the helper's browser) a click reached the page in about 40 ms and keys, moves and scroll were all forwarded.

**Said plainly.** The remaining delay is mostly the network distance to E2B; a closer E2B region (if one exists for the account) or running the machines near the users is what would cut it, not more code. Typing goes key by key, so it feels as fast as the scroll; there is no copy out of the machine (a paste in works). Dragging works (down, moves, up). There is no sound. The helper is told in words what a person did only as a count, never what was typed.
