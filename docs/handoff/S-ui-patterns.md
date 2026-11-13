# UI patterns (13 Nov 2026)

Built from `docs/ui-patterns.md`, in the order proposed, each tested and looked at in a real browser on a phone.

**Chat (a card over the bottom of the chat, scrolls inside):**
- One mechanism draws every question: boxes, a password box, tap-to-choose **chips**, **day chips** (today, yesterday, this/last week, this/last month, last 7/30 days, or two dates), a **comparison table** with a tap to pick, and a **preview** with "Do it". Forms are only ever in the chat.
- Helper tools: `ask_choice`, `ask_dates`, `compare_options` (Builder, Sales, Admin, Secretary). The job waits for the tap; the answer is a source the helper can cite (`form:` ref). A job that was not started from a chat gets a chat of its own ("... needs you").
- **Preview before a site job**: jobs started in the product that have no approved recipe say what they will do (read-only, may download, takes about a minute) and wait for "Do it"; declined means the site is never opened.
- **Live job strip**: what the job has done, the step it is on, time, a **Stop** button (the job ends at its next step and says so). When it finishes, each file it stored is a **file card**: type, name, **Open** (a download of a file belonging to a job in this chat only) and **Ask about it**.
- A recipe that takes a from and a to date asks one question with the day chips.

**Inbox:** snooze chips on decision cards (tomorrow, Monday, next week; per person; the card returns by itself; audited); a "while you were away" strip (what helpers finished in the last day, from records); a pointer card to a chat where a helper is waiting. No form is ever shown in the Inbox.

**Looked at and fixed (screenshots on a phone):** the card was clipped and "Done" wrapped (earlier round); chips stacked one per row inside a fieldset (now a row that wraps); a check-mark character in the stylesheet came out as garbage (now real characters). Also found by the tests: a helper's report was rejected because a person's tap had no source (now a `form:` ref); a finished job's steps were unreadable by the strip; snoozing hid a card for everyone (now per person).

**Tested:** `tests/cards.test.ts` (6 tests: form shapes and server checks, the three helper tools with a scripted model, the job with no chat and the Inbox pointer, preview declined/accepted with a real local browser, Stop, snooze rules, away strip), `tests/cards-ui.test.ts` (every card in a real browser, a real file download, Stop pressed, snooze click hides a card), `tests/formcard-ui.test.ts`. Related suites pass. Lint clean.

**Not built / not tested:** drop card, take-over view, hand-over chip, inline actions, snooze chips on alerts (see `docs/ui-patterns.md`). Not tested: a real helper (real model) choosing between these tools in a live chat; the cards on a desktop-wide Inbox (phone and the chat on desktop were looked at); the ms and zh strings are placeholders. New launch items: `docs/before-launch.md` 9 to 12.


## Round 2 (13 Nov 2026): drop a file, take over, inline actions

**Founder:** build the drop card, inline actions and the take-over view; the hand-over chip is not needed.

**Drop card.** A file field in the card, drawn as a dashed drop box. The file goes through the normal upload path (stored as a document, same checks), the answer is the document id; the helper tool `ask_file` returns its `[source_document:]` ref, readable with `read_document` and citable. 15 MB at most. Tested with a real file chosen in a real browser.

**Inline actions** (`web/alertactions.ts`). On an Inbox alert that points at a client's chat (unanswered mail, a quiet client): chips that send a ready instruction to that chat ("Reply for me", "Say we have it", "Nudge them") and a one-line box ("Or tell the helper what to say"). It is the same as typing in the chat; the helper's draft waits for "Do it"; the alert is marked done. Other alert kinds keep Done, Snooze and Not useful.

**Take-over** (`portals/takeover.ts`, `web/takeoverpage.ts`, new sandbox endpoints). The agent gets `need_takeover` for a CAPTCHA or any check only a person can pass. A card appears in the chat ("Open the live view", "Hand back"). The live view page shows the helper's browser as a picture (refreshed about once a second), lets the person click on it, type, press Enter/Tab/Backspace and scroll (with a zoom toggle for phones), and hand back; the helper then looks at the page again. Rules: only while that question is open and only in that chat; only organisation members; the browser can still open only the one site; what is typed is not recorded (the audit log keeps a count); start and end are audited; the person's own form posts on that site pass while they drive and are listed; it ends by itself when the question expires. Tested: the sandbox endpoints on a real E2B computer (a real picture, keys in, a post passing only while driving), the full flow through the runner on a local browser (the person's click reached the helper's page, the view closed, the count audited, nothing typed stored), and the live view page in a real browser (the picture loads, a click on the picture reaches the page, hand back works, a closed view shows nothing).

**Found by testing:** the page security policy blocked the live view's script and its pictures (now one fixed script allowed by its hash, and pictures only from `blob:` on that page); a stray file named `--only` was written by my scenario runner's argument parsing (fixed, removed); on a phone the helper's page was tiny (zoom toggle added).

**Not tested:** a real person on a real CAPTCHA on a real site (there is no safe public target; the practice check is an invented box), many people watching one view, a view left open for the full ten minutes, sound/gestures, and the ms and zh strings (placeholders). New launch items: `docs/before-launch.md` 13 to 16. Unrelated edits by someone else are in the working tree (platform facts for the helpers, `chat/approve.ts` and its test, Jev fixtures); they are not part of this work and not committed here, and `chat/approve.ts` has type errors of its own.
