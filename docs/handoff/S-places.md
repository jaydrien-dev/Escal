# Handoff: workflows read and write only where the platform can reach (7 Nov 2026)

## Built
- `workflows/places.ts` is the one list. Read steps may take `mailbox` or `uploads`; Look up steps `memory` or `web_page`; Notify steps `inbox`; Send steps `email` (or `whatsapp` once that flag is on). Nothing else exists: no web search, phone, text message or social media.
- A step may carry `source` / `channel`. The validator refuses anything outside the list, a source on the wrong kind of step, WhatsApp while it is off, and a source whose connection is not made yet, each in plain words.
- `source: web_page` behaves exactly like `connector: web_page` (page reader, helpers with a browser, sign-in wall).
- The plan view says where, in plain words ("Find the usual price (what your business already knows)"). The Builder prompt lists the allowed places and says nothing else exists.

## Tested
New test in `tests/capabilities.test.ts` (allowed, refused, flags, connections, helpers, plan wording). Lint, typecheck and 296 tests pass.

## Not tested
The live model obeying the new prompt lines (needs a key). Existing stored definitions are unchanged: a step with no `source`/`channel` still validates and runs as before.

## For the founder
- Leaving `source`/`channel` out stays allowed so nothing existing breaks; the default is what the platform really does (memory facts for Look up, the trigger's document for Read, the Inbox for Notify, email for Send). Say if new Builder drafts should be required to declare them.
- "Web search" is refused until a search service is chosen (it is in `docs/future-ideas.md`).
