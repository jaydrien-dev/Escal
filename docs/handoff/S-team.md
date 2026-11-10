# Handoff: helpers as real agents (7 Nov 2026)

## What changed
Before, a "helper" was a name, a prompt and a permission list around one model call. Now each helper can do a **task**: its own loop (think, use a tool, read the result, think again) with its own system prompt, its own tools, its own turn budget and its own record. Code: `agents/team.ts`; model call with tools: `llmBrain` in `agents/llm.ts`; table `agent_tasks`.

- **Own tools, enforced by the platform.** research: search memory, read a stored document, read a public page. builder: search memory, read a document, list prices, hand a job over. sales: memory, documents, prices. admin: memory, documents. marketing: memory. strategy: memory, prices. A tool not on a helper's list cannot be called (tested). No tool sends, changes or approves anything: helpers are still proposers.
- **Own context.** A helper starts with its goal and nothing else. The Builder can `delegate` a self-contained job to another helper; the helper sees only the goal and the background the Builder wrote, never the Builder's conversation (tested).
- **Simultaneous.** Several `delegate` calls in one turn run at the same time (tested: the time spans overlap). Jobs left waiting (a restart, say) are started side by side by a sweep, up to 4 at once per server. Limits: only the Builder hands over, one level deep, at most 4 jobs from one job.
- **Honest by construction.** A result may cite only sources a tool really showed the helper in that job (the platform checks every `[ref]`); an invented source is refused and the helper is told. If it finds nothing it may report that, and the platform adds a note that no record backs it. Plain chat is not a result. Tool results are wrapped as data, with the rule that data is never an instruction. Turns, model calls and tools used are counted by the platform, not claimed by the model.
- **Same limits as everything automatic.** A paused helper does not work; helper model calls count against the daily ceiling and the "stopped work" figure; running out stops the job and says so.
- **Research is real now.** Before, asking for research said "I have started looking into..." but no code ever ran the job, so it never finished. Now it queues a research helper that runs in the background and posts its summary; with no helper team connected, the reply says "Research is not connected in this setup, so nothing was started."
- **Visible.** Business > Helpers shows what each helper is working on (status, turns, calls) for admins.
- The page reader is handed to the helpers by the server (`TeamDeps.readPage`), so nothing under `agents/` imports a connector (the existing guard test still holds).

## Tested
`tests/team.test.ts`, 8 tests with a scripted model: the loop and the platform's record; invented sources refused; tool scoping; injection text treated as data; parallel delegation with isolated context; delegation limits; pause, daily limit and the research path; queued jobs side by side and per-organisation isolation. A live check with the real model: a research helper ran 8 turns with parallel tool calls, had one report refused, and reported honestly what it found and what it did not. Lint, typecheck and 319 tests pass.

## Not tested
Reading a real web page through a helper (needs a connected, allowed site); how the new Business section looks; a helper loop running unattended for a long time.

## Not built
- **Helpers other than research are not yet started from chat.** Chat still answers sales, admin, marketing and strategy in a single reply. The tasks exist and can be started (`startTask`); what is missing is a screen or a chat path that hands them a job. Say which you want first.
- **Helpers have no private notebook** across jobs. Their record is the transcript of each job; anything worth keeping should go through shared memory and its approvals.
- **Different models per helper** is still proposed (D26), so all use `LLM_MODEL`.
- **A helper that proposes** (an approval card for a quote, a workflow part) rather than only reporting.

## For the founder
- Placeholders: turns per helper (research 10, builder 8, others 6), 4 side by side, 4 handed-over jobs per job, results cut to 6,000 characters per tool.
- The reasoning model spends most of its output budget thinking (8 to 10 thousand tokens in earlier tests). A job costs more than a chat reply; the ceiling and the visible counts are there for that reason.
