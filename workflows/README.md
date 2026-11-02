Workflow engine and builder (creation path), Session 6.

- `definition.ts`: the definition shape, deterministic validation, plan view, step diagram, change summary.
- `engine.ts`: versions, activation request, rollback, practice mode, sandbox, run lifecycle.
- `builder.ts`: turns a plain-language request into a draft (one question at most).
- Activation approval lives in `approvals/approvals.ts` (kind `activation`).
