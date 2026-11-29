# Blind live eval triage

**First run:** 12 cases at `HEAD 8354096`, live-eval work uncommitted — **10/12 passed**. Two genuine harness bugs, not flaky checks.
**Current result:** `live-blind.json` — **12/12 passed** from a fresh `npm run eval:live -- --yes` at 2026-11-28T17:48Z after the fixes below. The pre-fix 10/12 is recorded here only.
**Status:** fixed in code, covered by deterministic tests, and confirmed by a clean live re-run.

| Case | Failure | Root cause | Fix | Regression test |
|---|---|---|---|---|
| `B08-shortlist-recheck` | `shortlist stored: failed` | `isUserList()` only recognised comma-separated lists, so `Shortlist 5 CRM tools for a 20-person sales team.` was routed as a fresh web question instead of being saved as the user's own statement. Turn 2 then honestly said it had no record. | `src/core/orchestrator/turn.ts`: also accept an imperative/past shortlist with a counted list noun (`5 CRM tools`), still excluding anything with `?`. | `tests/turn.test.ts` — stores the statement with zero searches; a question with `?` still searches. |
| `B09-chitchat` | `no web search: failed` | `SMALL_TALK` matched only bare greetings. `hello there` fell through to `isFollowup()`, where `there` looked anaphoric, so it opened a search for the word "there" and returned dictionary junk. | `src/core/router/chat.ts`: new `GREETING` pattern for `hello/hey/hi` + social tail (`there`, `folks`, …), wired into `isIdentityOrChat()`; `src/core/router/intent.ts`: routes it to `chat` before the follow-up branch. | `tests/turn.test.ts` — `hello there` and `hey folks` route to `chat` with zero searches, while `hello pricing` still searches. |

## Verification after the fix

`npm run typecheck` ✅ · `npm test` ✅ **254 passed** · `npm run build` ✅ · replay eval ✅ (9/9, 21/21, 3/3, held-out 12/12 + 6/6).

The blind cases themselves were **not edited**; they caught two real defects, which is what a blind set is for. No prompt, zone, verdict or guard was tuned to make them pass.
