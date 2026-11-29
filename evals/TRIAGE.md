# Eval triage log

Only change an assertion after deciding whether the **harness**, the **fixture**, or the **check** is wrong. Never weaken a check just to pass.

| Date | Case | Decision | Before → After | Why |
|---|---|---|---|---|
| 2026-11-28 | (P8 bootstrap) | — | suite created | Initial runner, cases 1–21, held-out, ablation, measure. Failures must be triaged here before edits. |
| 2026-11-29 | `heldout-after` | new set | placeholder copy → genuine 6-case replay set | Replaces the adaptive copy with new vendors/phrasings that target the two live failures (B08/B09) and four guardrails. No assertion was weakened. |

## Rules

1. If the harness is wrong → fix code + add/adjust a unit test; leave the eval assertion.
2. If the fixture is wrong → fix the recorded page/snippet; note it here.
3. If the check is wrong → change it here with before/after and a one-line reason.
