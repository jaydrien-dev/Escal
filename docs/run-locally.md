# Taking Escal local (own machine or a business's own server)

The aim (founder, 16 Nov 2026): the whole codebase can be lifted onto a business's own hardware, so a model trained for that one business can run beside it. **No training code exists yet** (CLAUDE.md, Stage C); this page only says what already runs locally and what does not.

## Runs locally today
| Part | How |
|---|---|
| The app | `npm start`; `Dockerfile` for a container |
| Database | Any Postgres; `DATABASE_URL` |
| Files | `STORAGE_ROOT` (a folder per business) |
| The model | Any OpenAI-compatible server (Ollama, vLLM, llama.cpp): set `LLM_BASE_URL` and `LLM_MODEL`; no `OPENROUTER_API_KEY` needed when the base URL is set |
| Voice | `STT_BASE_URL` at a local Whisper server |
| Network | `NET_MODE=offline` with `NET_ALLOW_HOSTS` limits what the app may reach |
| A business's data | `tenancy/export.ts` takes it all away |
| Operator | Runs inside the app (`agents/operator.ts`); turn off with `OPERATOR_OFF=1` |

## Does not run locally yet
- **Jev** (typed decisions) is a hosted service (`JEV_BASE_URL`). It is mandatory and must not be replaced by a model. A local Jev is a decision for the founder.
- **The helpers' browser and computer** use E2B machines (`portals/`). Without them, site and computer jobs are unavailable; everything else works.
- **A model trained per business** needs the Stage C pieces (opt-in, derived snapshots only, `model registry`, schema exists, no code). Any model a business trains must pass `npm run evals` before it is trusted, and a smaller local model will need the operator's and helpers' prompts re-checked.
