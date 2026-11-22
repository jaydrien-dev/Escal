# Dynamic cards: a UI tailored to each situation (proposal, 13 Nov 2026)

Founder's brief: instead of one fixed screen, the chat shows a small, tailored interface for whatever the helper needs right now (a form, a choice, a picture of progress), and the Inbox does the same for decisions. Rule from the founder: **the form card lives in the chat only, never in the Inbox.** Status after the build of 13 Nov 2026 is in the State column: Built means built, tested in a real browser on a phone and a desktop, and looked at.

The idea is one mechanism with many shapes: a helper states WHAT it needs as a small typed spec, the platform draws the right card, the answer goes back to the waiting job, nothing typed is stored unless it is a record anyway. New situations then cost a spec, not a screen.

## Chat (a card over the bottom of the chat, scrolls inside, never the whole page)

| Situation | Card | Why it is lazy | State |
|---|---|---|---|
| A site wants a sign-in, a code, dates, a pick | **Form card**: boxes, date picker, tap-to-choose chips, "remember" bottom-left, "Done" bottom-right | The platform reads the boxes off the page; the person only types | **Built** (`chat/forms.ts`, `web/formcard.ts`) |
| A few options and a decision (which of two prices, which client, which branch) | **Choice chips**: one tap, no typing | A tap instead of a sentence | **Built**: helper tools `ask_choice`, `ask_dates` (tap this week, last week, this month, last 7 days ... or pick two dates) |
| A job that will cost money or time (a portal run, a large read) | **Preview card with "Do it"** that states what it will open, that it will ask again before anything that sends, pays, orders or deletes, and the cost so far today | Same shape as the quote preview people already know | **Built** for portal jobs: a "Do it" preview before a job that has no approved recipe (on in the product; off in tests) |
| A job is running | **Live strip**: a short timeline ("signed in, opened Statements, downloaded 2 files"), time and spend so far, a Stop button | Nobody wonders whether it is stuck | **Built**: ticks for what it has done, the step it is on, time, and Stop (a job ends at its next step and says so) |
| A helper stored a file | **File card**: name, one line of what it says, and the next step as buttons ("use these prices", "file it", "ask about it") | The next click is already chosen | **Built** for files from portal jobs: type badge, name, **Open** (a download, only files of a job in this chat) and **Ask about it** (fills the message box) |
| Two or three things to compare (supplier prices, two quotes) | **Compare card**: a small table, the best cell marked, a pick button per column | The answer is visible without reading | **Built**: helper tool `compare_options` (a table of 2 to 4 options, tap one) |
| A helper needs a file only a person has (a statement, a signed form) | **Drop card**: "drop the PDF here", with what it is for | Replaces a back-and-forth | **Built**: helper tool `ask_file`; a drop box in the chat card, the file is stored as a document and the helper gets its ref |
| A date range is needed | **Range chips**: this week / last week / this month / pick | One tap | **Built** (same chips; recipes that take a from and a to ask one question) |
| A change to a record is proposed | **Before / after card** with the source line, "Do it" and "Not this" | The person sees exactly what changes | Partly built (quote previews) |
| A client's order or job has stages | **Stage line** with the current stage lit | Orientation at a glance | Built for clients |
| A sign-in needs a person to see the page (a CAPTCHA) | **Take-over view**: a live window onto the helper's browser for the person to solve it, then hand back | Turns "cannot do" into "one tap" | **Built** (founder said build it, 13 Nov 2026): a card with "Open the live view"; the page shows the helper's browser as a picture, your clicks and typing go in, then "Hand back" |

## Inbox (decisions and alerts; no forms here)

| Situation | Card | State |
|---|---|---|
| Many similar approvals | **Group card** with one "approve all" | Built |
| Several previews waiting | **Plan card** with tick boxes and one button | Built |
| Something the person cannot handle now | **Snooze chips**: tomorrow / Monday / next week, per person, the card comes back by itself | **Built** for decision cards (alerts: not yet drawn with chips) |
| Something a teammate should handle | **Hand-over chip** | **Not needed** (founder: every client is visible to the whole organisation and anyone opens its chat from the organisation list) |
| The person has been away | **"While you were away" strip**: what the helpers did, newest first, one line each, undo where possible | **Built**: a collapsed strip of what helpers finished in the last day, from records |
| Money at risk | **Risk bar** on top: total waiting, oldest, largest | Partly built (owner view) |
| An alert has an obvious next step | **Inline action** on the alert: one-tap chips that send a ready instruction to that client's chat ("Reply for me", "Say we have it", "Nudge them") and a one-line box to say it your own way; the alert is marked done | **Built** for the alerts that point at a client's chat (unanswered mail, quiet clients) |
| A helper is waiting for a person in a chat | **Pointer card**: says what is asked and jumps to the chat (the question itself stays in the chat, never the Inbox) | **Built** |

## Still not built

- Inline actions for the other alert kinds (prices ending, overdue actions, failed jobs): each needs its own next step.
- "When the client replies" as a snooze.
- A safe preview of a fetched file inside the page (files only download for now).
- Take-over: sound, pinch-zoom gestures, and showing who else is watching.

## Order I would have built them (done in this order, except the last)

1. Choice chips and range chips (a form with one field; tiny).
2. The preview-with-"Do it" for portal jobs and the live strip (they make the new machine feel safe).
3. File card and compare card (they make what the machine fetched useful).
4. Snooze chips and the "while you were away" strip in the Inbox.
5. Take-over view last: it changes what we promise about privacy.
