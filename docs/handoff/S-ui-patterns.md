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
