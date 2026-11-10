# Handoff: built against the competitor-review failures (6 Nov 2026)

## Built
No success claims from the model (prompt rule + note on claims); no filler plans (evidence coverage check); honest test wording; a daily ceiling on automatic model calls with visible spend and a Settings control; support address in the footer; the evidence digest also learns from uploads.
## Tested
`tests/honesty.test.ts` (3), dispatch ceiling test, thin-plan test, web test for spend and support. All suites pass.
## Not tested
The claim detector on real model output (it is a pattern list: it will miss some phrasings and flag some innocent ones); a real day of usage; billing (does not exist).
## For the founder
Defaults to confirm: 300 model calls a day, 50% of steps must cite evidence. Billing is usage as used, failed or not (your call, 6 Nov). Because failed work is paid for, keep the other protections strong: visible spend, the daily ceiling, early stops, no silent retries. Someone must answer `SUPPORT_EMAIL` within a day.
