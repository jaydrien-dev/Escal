# Handoff: the Secretary (11 Nov 2026)

## Built
- Seventh helper `secretary` (capabilities, routing, DB checks, icon, string, team job spec with `find_free_slots`). `CLAUDE.md` updated.
- `agents/secretary.ts`: transcript reader (txt, vtt, srt), minutes with cited lines and validation, chunking for long transcripts, action items, the calendar (events, free slots), the daily brief.
- `chat/meetings.ts`: an uploaded transcript in a session chat becomes minutes in the chat and, in a client's session, a follow-up draft for "Do it".
- `web/today.ts`: "Today" at the top of the Inbox with buttons to finish or take an action item.
- `meeting_actions` table and migration; `cleanDraft` in `agents/checks.ts`.

## Tested
- 13 Secretary tests (reading, validation, chunking, records, owners, permissions, upload flow, follow-up with a flagged figure, non-transcripts, failures, free slots, the brief, a Secretary job) plus a web test and a cleanDraft test; whole suite passes.
- Live with Haiku: minutes and a follow-up from a synthetic transcript; Jev: transcript 10/10, routing 98% (56).

## Not tested
- A real transcript export from Zoom, Meet or Teams (only synthetic text, vtt and srt shapes); time zones other than the fixed offset; real calendars; long transcripts live.

## Decisions and questions for the founder
- Confirm or change the UTC+8 offset and 9 to 18 working day (placeholders), and whether they should be a per-organisation setting.
- Should an action item with a due date also remind its owner by the daily digest email?
- Which of Zoom, Meet and Teams first, when connections are built.
