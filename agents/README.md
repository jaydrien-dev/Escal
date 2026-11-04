Agents (spec 6): ops, sales, admin, customer service, marketing, strategy, research, builder. See docs/handoff/S7.md.
Shared rules are in core.ts: pause check, one output record, memory usage, approval cards. Agents never send.
Research (`research.ts`) was split out of strategy on 4 Nov 2026; the Builder joined the agent list the same day. Each has its own pause switch, approval workflow and outputs.
