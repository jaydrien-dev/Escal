# Handoff: a chat for each client, no single main workflow (8 Nov 2026)

## What changed
- **Clients.** A client is a `counterparties` row (type client) plus a chat thread (`chat_threads.client_id`). `chat/clients.ts`: `createClient`, `setClientStage`, `stageList`/`setStages` (admin), `shareClient`, `visibleClientIds`. The stage is on the counterparty; every move is an audit event (`client.stage_changed`, by a person).
- **Chat list.** Clients are listed first, each with its stage, under "Clients"; other chats under "Other chats". A client chat is listed even before anything is said. The landing page has "Add a client". In a client chat there is a stage picker and, for an admin, a "let this person see this client" picker.
- **Who sees a client.** Admins see all. An employee sees the clients they opened and the ones an admin shared (`client_access`, ends with `revoked_at`, nothing deleted). A hidden client's chat reads as "does not exist" by list, id, send, stage and share.
- **No main workflow.** Removed `is_main` (column, index, DAL, code), the special Operations chat, the finish gate and `workflows/main.ts` (now `workflows/design.ts`). A Builder chat builds one workflow a message at a time; the thread remembers its workflow (`chat_threads.workflow_id`). Business shows every running workflow ("Your rules"); an admin gets a link to describe or change one in a chat; a draft goes live from the Business workflow list as before. Shadow mode now follows every workflow's newest draft (agents' own workflows excluded). The first draft from evidence still happens once, by itself, as an ordinary workflow.
- Migration `a chat for each client, 8 Nov 2026` (idempotent; also drops `is_main`). CLAUDE.md, master.md (revision block, open decisions), decisions.md and future-ideas.md updated.

## Tested
`tests/clients.test.ts` (5): own chat and stage, listing, audited stage moves, admin-set stage list, employee visibility and sharing, cross-tenant. Reworked: builder-honest, shadow, web12 (rules tests), migrations. Lint, typecheck and all tests pass (see the final run).

## Not tested / not built
- The client pages in a real browser (the new forms, the stage tag styling) have no browser test; only the logic is tested.
- **Not built:** stage moves from recorded evidence and deadlines (13H); mail finding its client; a stage-list editor screen (the function exists, no page); revoking access (the column exists, no function); payments (Stripe) and payment chasing (master.md, future-ideas); helpers other than Research starting tasks from chat.
- **Changed behaviour to know:** an employee now sees a running workflow only if an admin assigned it to them (before, the main workflow was visible to everyone). Changing an existing workflow from chat only works inside the chat that built it.
- Dead code: the Builder's one-question path (`answer`) is unreachable from chat now; left in the builder.

## For the founder
Stage names, closing, deadlines, and whether employees should see all clients by default are open (master.md).
