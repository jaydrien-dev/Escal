# Handoff: the Builder chat said it built something, and for a pasted procedure it often had not (7 Nov 2026)

## What was wrong (found by replaying the message through the real chat path, with addresses swapped for placeholders)
1. The model spent its whole 4,096-token allowance thinking and returned nothing. The app showed only "The Builder could not be reached", which hides the cause.
2. When the model did answer, the checker refused the whole draft because the model had *suggested* helpers who cannot do a step, even though the platform assigns helpers itself afterwards.
3. The claim guard on model-written text caught "I've sent/completed/updated" but not "I've built/created/set up/added", so a model-written reply could claim a build with no note. I could not tell which path your message took; the replay showed causes 1 and 2 on the Business chat, cause 3 applies to the Chat tab.

## Built
- `agents/llm.ts`: `CutOffError` when the reply was cut short; `strict` and `effort` options. The Builder asks for 20,000 tokens and low thinking (this model ignored "low", so the room is what helps).
- `workflows/builder.ts`: wrong helper suggestions are dropped before checking; a refused draft gets one more try, told the checker's exact reasons.
- `chat/chat.ts`: a message over 1,500 characters is read in parts (at most 8), each on top of the last. The reply states what is in and what is not ("Part 1 is in... Part 2 was not added, and neither were the parts after it"), from the saved drafts, never from the model. A cut-off says so plainly.
- `agents/writer.ts`: claim guard now covers built, created, set up, added, configured, implemented, generated, activated, launched, documented, captured, and "has been ...".

## Tested
`tests/builder-honest.test.ts` (5 tests): splitting, honest partial reply with the canvas matching the words, plain cut-off message with nothing created, wrong helper tolerated, claim guard. Lint, typecheck and 302 tests pass. Replayed the real procedure with the live model three times: part 1 built 10 to 15 steps each time; part 2 built once and was honestly refused once.

## Not fixed, and you should know
- **Two-person approval is drawn as one approval.** The procedure says two senior managers must approve; the Builder drew "Get 2 senior managers approval" as an ordinary approval step, which one admin can approve alone. The label promises something the platform does not enforce. Needs a real multi-approver rule (your decision) or the Builder told not to claim it.
- **"Every 30 minutes until confirmed" and the 60-minute acknowledgement** become single draft steps; the platform has no repeating step.
- The same cut-off risk exists for the writer (2,048 tokens) and document extraction (4,096) with a thinking model; not changed.
- Part size (1,500) and the maximum parts (8) are placeholders in `config/asks.ts`.
