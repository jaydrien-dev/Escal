# Future ideas

Ideas the founder wants kept. Nothing here is planned, decided or built. An idea becomes work only when the founder moves it into `master.md` as a session. Judge each by the laziness rule: does it remove a place to look, a thing to type, or a question to answer?

## More of the business inside the platform (6 Nov 2026)
| Idea | Why it is lazy | Builds on | Blockers |
|---|---|---|---|
| Documents out of memory: quotes, purchase orders, invoices and delivery orders as ready PDFs, one tap to approve | Replaces retyping in Word or Excel | Drafts, memory | Templates, PDF output |
| WhatsApp: messages in, drafts out, tap to approve | It is where most Asia SMBs talk to suppliers and clients | Flag and most of the code exist | WhatsApp API terms (open decision), flag stays OFF until then |
| Contacts that build themselves: every supplier and client with usual items, prices, last contact, learned from mail and uploads | Nobody updates an address book | Memory, mail evidence | None |
| Shipment tracking: tracking numbers from courier mail, status read from public tracking pages | Answers "where is my order" with no one checking | Public page reader, Sales and service delivery role | Per-site terms of use |
| Replies in the client's language (English, Bahasa Malaysia, Mandarin) | Removes a translation step | Writer, Jev for language detection | None |
| Who owes whom: invoices matched with an uploaded bank statement, overdue reminders drafted | The owner never builds a chase list | Memory, extraction | Accounting is deferred, so read-only |
| Phone camera capture of delivery notes and receipts | Beats typing | Image extraction | None |
| Weekly owner summary by email: what happened, what is stuck, what is due | Nothing to open | Digest sender | None |
| Public enquiry form and a client status link | Cuts "where is my order" messages | Inbox, tasks | Outward-facing; privacy review |

## Outcomes that make the platform hard to leave (chosen by the founder, 6 Nov 2026)
The aim: the more it is used, the more it knows, so starting over elsewhere is unreasonable. The hold is accumulated understanding, never trapped data: export stays easy (see `memory/long-term-vision-ownable-system`). Every number shown comes from what the platform itself recorded, never an estimate (honesty rule). Not chosen: the month-end pack for the accountant.

| # | Idea | Why it is lazy | Builds on | Blockers |
|---|---|---|---|---|
| 1 | Mistakes caught before they leave: new quotes, orders and invoices compared with memory (quantity differs from the order, duplicate invoice, price differs from the last agreed). Shown as "n mistakes caught" in the closing Inbox state | Nobody double-checks by eye | `compare` step, memory, audit counts (`countActions`), Inbox closing state | Which differences count as a mistake (Jev decides, not a model). Not a standing price watcher (D24): it checks documents as they arrive |
| 2 | Nothing falls through: a quote with no reply after N days, or a promise gone quiet, becomes a drafted nudge for one tap | Replaces a chase list nobody keeps | Mail evidence, tasks, drafts, approval | N days is a placeholder to tune. A nudge to a third party is still sent only on approval |
| 3 | Replies in the owner's own voice, learned from the Sent folders | Drafts need no rewording | Sent-folder pull, Writer | Privacy rules on what is learned from; a style check before drafts are trusted |
| 4 | Ask the business: Chat answers "what did we pay supplier X last time?" in seconds, with its source | Replaces asking the one person who knows | Chat, memory, source on every value | Answer only from memory; say "not enough to know yet" otherwise |
| 5 | Handover without effort: when someone is away or leaves, their open work and usual way of doing things is summarised for whoever takes over | No handover meeting or document | Tasks, workflows, memory | Must not become per-person scoring (spec rule): summarise work, never rate people |
| 6 | Repeat orders: "last ordered 6 weeks ago, you usually reorder every 5", as a drafted order | Nobody tracks reorder dates | Memory, history, drafts | A pattern from history only, not price watching (D24). Threshold for "usually" is a placeholder |
| 8 | Monthly "what I did for you" note to the owner: emails read, drafts accepted unchanged, mistakes caught, items settled without asking | Makes the value visible without asking | Audit counts, digest sender | Counts only, no invented minutes saved. Needs idea 1 for the mistakes line |

## Helper abilities to add later (`agents/capabilities.ts`)
- Sales and service: message and phone services to speak to the outside world; deliveries coordination.
- Marketing: social media and advertising services.
- Research and Builder: a web search service (today they only read pages they are given an address for). Needs a provider and key.
- Admin: may be removed if nobody uses it.

## Bigger moves
- Idea-to-business for people with no business yet (spec D21, Stage D, flag OFF). Focus is existing businesses first (founder, 6 Nov 2026).
- Reply-by-email approvals (needs safe handling of who is replying).
- Portal capture behind a login (today a person does it, assisted manual).
- Accounting, e-invoicing, HR (deferred by the spec).
- Self-hosted install with a local model and a local Jev stand-in (see `memory/long-term-vision-ownable-system` notes and the portability guards).
- Native app and push notifications.
- Real translations for Bahasa Malaysia and Mandarin (a native speaker must review). Today ~500 strings show English; the newest Inbox strings have unreviewed drafts marked `TODO-TRANSLATE`. On hold (founder, 6 Nov 2026).
- Price age flag: warn when a price has not been confirmed for a while. Needs a `confirmed_at` on prices and an age the founder sets (no guessed value). Ended prices already stop a quote (7 Nov 2026).
- Supplier performance record built from jobs (late, wrong, changed after confirming). Needs the job record (Session 13H). About suppliers, never about staff.
- Export as a zip with the original uploaded files (today's export is JSON with the text read from them).
- Undo for approved items (founder, 6 Nov 2026: on hold). An approved step may already have run or sent, so "undo" is only honest for what has not been dispatched. The safe form is a short hold before anything leaves, then undo inside it, recorded as a new audit entry (the log stays append-only). Needs the engine to say what is still reversible.

## Payments and chasing (founder, 8 Nov 2026)
- (Dropped by the founder, 8 Nov 2026: no payment service for now; payments are marked by hand.)
- The Sales helper drafts polite payment reminders by email from the client's record. Drafts for approval; sending stays OFF until third-party send is switched on.

## Plug and play: not built yet (founder asked to record these, 10 Nov 2026)
Built so far: one sign-in for mail, files and calendar; the day-one brief; suggested folders; the relevance filter; quiet-quote follow-ups; mail drafts. Still to do:

| Idea | What it needs | Notes |
|---|---|---|
| Dropbox as a file source | One `FileSource` adapter and Dropbox sign-in (app key and secret, its own scopes) | The sync, versions, filter and memory path do not change. Common in small Asia businesses |
| Box as a file source | Same shape as Dropbox | Larger clients |
| A shared folder on a computer or office server | A small local agent or a mounted path, which fits the self-hosted direction | Many small businesses never moved to the cloud |
| Google Contacts and Outlook contacts | Extra read scope on the one sign-in, a contacts target in extraction | Gives the client and supplier list on day one; each entry a proposal with its source |
| CSV bulk import of clients and suppliers | A chat upload read into proposals (a `contacts` extraction target), one tap to confirm | Uploads stay in session chats only; confirm-by-tap like everything else |
| Defaults proposed from the business's own history | Past quotes and approvals to learn from | The margin rule and usual stages, proposed and approved; a new business has no history, so this waits |
| Meeting transcripts (Meet, Zoom, Teams) | Read scopes and a transcript reader | Promises and decisions made on calls |
| WhatsApp chat export as a source | A reader for the export file | Works before the WhatsApp API is approved |
| Phone camera capture of delivery notes and receipts | Image upload from a phone in a session chat | Image extraction already exists |
| "Forward anything here" on the Getting started card | Show the forwarding address on the card | The address and the intake already exist |
| WhatsApp through Twilio | Approved sender and message templates, the 24-hour rule, webhook signature check, per-message cost shown with spend | Provider confirmed, work on hold (founder, 10 Nov 2026). Quiet-quote nudges must become approved templates |
| Hide the separate mailbox and files sections once the one sign-in is used | A small settings change | The separate ones stay for anyone who wants only one |
| Saving back to files from the one sign-in | A separate, later choice | The one sign-in is read only |

## Microsoft 365 sign-in (switched off, founder, 11 Nov 2026)
Mail over IMAP, OneDrive and SharePoint files, and Calendar for Microsoft accounts. It is built and tested (adapters, sign-in with the per-service tokens Microsoft needs, the one sign-in for all three) and switched off: no button, and its sign-in routes refuse (`SIGN_IN_PROVIDERS` in `config/asks.ts`). To turn it on: add `'microsoft'` there, register the app in Microsoft Entra (steps in `docs/INTEGRATIONS.md`, "Future additions"), and set `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`. Company accounts need their admin to approve the app and to have IMAP enabled; publisher verification is advisable. Not yet tried against a real Microsoft account.

## Model-using standing checks (founder, 12 Nov 2026: "ok for now, but keep in future additions")
- A weekly Admin review of margins and quotes that need a decision, written as an approval item.
- Drafted nudges for unpaid orders and open supplier questions (the quote chaser already does this for quiet quotes).
- Reading attachments (invoices, delivery notes) and matching them to orders, with every value cited.
Each would be a check in `agents/standing.ts` with `usesModel: true`: off until an admin turns it on, under the daily ceiling, recorded before it starts.

## Waiting on something outside the code (13 Nov 2026, product-habits round)
| Idea | What it needs |
|---|---|
| Push notifications to the phone | A push service and its keys; the app is installable already (manifest and icon), and the email digest covers it meanwhile |
| A forwarding address ("forward any email and it becomes work") | An inbound mail domain and a receiving service; today, forward to the connected mailbox and the Inbox clerk reads it |
| Photo of an invoice, voice note | Attaching a photo works through the chat (image reading); voice needs a speech-to-text key (the button appears once one is set) |
| Offline approvals queue | A service worker design that never caches private pages; not started |
| "Minutes saved" in the weekly line | A founder number for what one handled item is worth; the line counts things handled until then |
| Undo for price-book updates | Prices are never deleted; an undo would end the new ones and restore the old dates; not started |
| Admins' one-tap from the email | By design admins sign in (two-step); a "stay signed in on this device" choice would need the founder's call on session rules |
| WhatsApp | On hold (Twilio chosen) |

## Standing orders (founder, 13 Nov 2026: "put standing orders in future ideas")
An admin lets the platform approve a defined kind of preview by itself, for one client, within limits. Not built.
- Scope: one client, one kind (a quote, or an order to a supplier); a maximum total and currency, a minimum margin (for a quote), an expiry date and a maximum number of uses. Every number is typed by the admin; none has a default.
- Recorded as approved under the standing order, naming the admin who set it, with each use listed on one page and a one-tap revoke.
- Stops at once while everything is paused, when the order expires or runs out, or when anything about the preview is unusual (an ended price, a margin under the limit, a total over it).
- Explicit warnings, and a tick box, before an admin can create one. Sending under a standing order would need its own second switch, off by default, with its own warning.
- Needs the founder to confirm the exception to "nothing is sent without someone pressing Do it" in `CLAUDE.md` before it is built.

## Machines and portals (13 Nov 2026)
| Idea | Why it is lazy | Builds on | Blockers |
|---|---|---|---|
| Recorded recipes on a schedule: "every Monday, fetch last week's statements from this site", with the result waiting in the chat | Nobody remembers to log in and download | Portals, recipes with date parameters, standing orders | Founder: not now; needs the form-request persistence in docs/before-launch.md first |
| Take-over view: a live window onto a helper's browser so a person can solve a CAPTCHA or approve a page, then hand back | Turns "cannot do" into one tap | Machine agent | Privacy of what the window shows; cost |
| Dynamic cards for more situations (choice chips, job strip, file card, compare card, drop card, snooze chips) | A tailored screen for each situation without building a screen each time | Form card | See docs/ui-patterns.md |
| **Site memory**: what an agent learns about a site (where things are, how the menus work, quirks it hit, which login boxes exist) kept as business memory and read at the start of the next job on that site, so a different job on a known site does not start from nothing. Recorded with its source run, a trust label and the privacy check, like any other memory; a recipe stays the exact-replay layer on top | Agents work like a person who remembers the site | Portals, recipes, shared memory, the run record | Founder: later (13 Nov 2026). Needs a rule for what is safe to remember about a site and how stale knowledge is retired |

