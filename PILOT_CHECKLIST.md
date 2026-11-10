# Pilot checklist: Stage B gates (spec 17.2)

Real data from the two design partners may enter only after **every** box below is checked **by a person**.
The build never ticks a box. Until then the product takes synthetic or anonymised data only.

| Gate | Done | Signed off by | Date | Evidence (link or file) |
|---|---|---|---|---|
| PDPA review by a Malaysian lawyer | [ ] | | | |
| Data-processing terms with OpenRouter and the host of the chosen model, reviewed | [ ] | | | |
| Data-processing terms with TypeSafe, reviewed | [ ] | | | |
| Data-processing terms with ElevenLabs, reviewed | [ ] | | | |
| Signed design-partner agreement (partner 1) | [ ] | | | |
| Signed design-partner agreement (partner 2) | [ ] | | | |
| Accuracy above the launch threshold on the labelled set | [ ] | | | |
| Approval, audit, and rollback verified in a rollback drill (in staging) | [ ] | | | |
| Penetration test on the public surface | [ ] | | | |

## Gates as a plain list

- [ ] PDPA review by a Malaysian lawyer
- [ ] Data-processing terms with each model provider (OpenRouter and the host of the chosen model, TypeSafe, ElevenLabs), reviewed
- [ ] Signed design-partner agreement
- [ ] Accuracy above the launch threshold on the labelled set
- [ ] Approval, audit, and rollback verified in a rollback drill
- [ ] Penetration test on the public surface

## Stage B exit (after real data is allowed)

- [ ] Both partners use it weekly for 30 days
- [ ] Measurable reduction in re-keying time
- [ ] No critical errors

## Notes for the person signing

- The rollback drill in `docs/runbook/rollback-drill.md` ran locally on synthetic data, not in staging. It does not tick the drill gate.
- The accuracy threshold is set in `config/thresholds.json` (to be tuned). The labelled set in `fixtures/labelled/` must be measured with `npm run evals`.
- Moving past Stage A needs a code change to `config/stage.ts` made by a person; the build has no switch for it.
