# Dynamic cards: a UI tailored to each situation (proposal, 13 Nov 2026)

Founder's brief: instead of one fixed screen, the chat shows a small, tailored interface for whatever the helper needs right now (a form, a choice, a picture of progress), and the Inbox does the same for decisions. Rule from the founder: **the form card lives in the chat only, never in the Inbox.** Everything below is a proposal except the first row. Nothing else is built.

The idea is one mechanism with many shapes: a helper states WHAT it needs as a small typed spec, the platform draws the right card, the answer goes back to the waiting job, nothing typed is stored unless it is a record anyway. New situations then cost a spec, not a screen.

## Chat (a card over the bottom of the chat, scrolls inside, never the whole page)

| Situation | Card | Why it is lazy | State |
|---|---|---|---|
| A site wants a sign-in, a code, dates, a pick | **Form card**: boxes, date picker, tap-to-choose chips, "remember" bottom-left, "Done" bottom-right | The platform reads the boxes off the page; the person only types | **Built** (`chat/forms.ts`, `web/formcard.ts`) |
| A few options and a decision (which of two prices, which client, which branch) | **Choice chips**: one tap, no typing | A tap instead of a sentence | Idea (a form with one choice field; the card exists, the helper tool does not) |
| A job that will cost money or time (a portal run, a large read) | **Preview card with "Do it"** that states what it will open, that it is read-only, and the cost so far today | Same shape as the quote preview people already know | Idea; reuses the approval pattern |
| A job is running | **Live strip**: a short timeline ("signed in, opened Statements, downloaded 2 files"), time and spend so far, a Stop button | Nobody wonders whether it is stuck | Idea; the run record already holds the steps |
| A helper stored a file | **File card**: name, one line of what it says, and the next step as buttons ("use these prices", "file it", "ask about it") | The next click is already chosen | Idea |
| Two or three things to compare (supplier prices, two quotes) | **Compare card**: a small table, the best cell marked, a pick button per column | The answer is visible without reading | Idea |
| A helper needs a file only a person has (a statement, a signed form) | **Drop card**: "drop the PDF here", with what it is for | Replaces a back-and-forth | Idea |
| A date range is needed | **Range chips**: this week / last week / this month / pick | One tap | Idea; the recipe parameters already understand these words |
| A change to a record is proposed | **Before / after card** with the source line, "Do it" and "Not this" | The person sees exactly what changes | Partly built (quote previews) |
| A client's order or job has stages | **Stage line** with the current stage lit | Orientation at a glance | Built for clients |
| A sign-in needs a person to see the page (a CAPTCHA) | **Take-over view**: a live window onto the helper's browser for the person to solve it, then hand back | Turns "cannot do" into "one tap" | Idea; privacy and cost to decide first |

## Inbox (decisions and alerts; no forms here)

| Situation | Card | State |
|---|---|---|
| Many similar approvals | **Group card** with one "approve all" | Built |
| Several previews waiting | **Plan card** with tick boxes and one button | Built |
| Something the person cannot handle now | **Snooze chips**: tomorrow / next week / when the client replies | Idea |
| Something a teammate should handle | **Hand-over chip**: pick a teammate, they see it with the context | Idea |
| The person has been away | **"While you were away" strip**: what the helpers did, newest first, one line each, undo where possible | Idea (the activity page has the data) |
| Money at risk | **Risk bar** on top: total waiting, oldest, largest | Partly built (owner view) |
| An alert has an obvious next step | **Inline action** on the alert (reply, requote, call) so nobody opens a chat to start | Idea |

## Order I would build them

1. Choice chips and range chips (a form with one field; tiny).
2. The preview-with-"Do it" for portal jobs and the live strip (they make the new machine feel safe).
3. File card and compare card (they make what the machine fetched useful).
4. Snooze chips and the "while you were away" strip in the Inbox.
5. Take-over view last: it changes what we promise about privacy.
