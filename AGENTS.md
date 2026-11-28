# AGENTS.md

Cortex is a chat agent with exactly one tool: web search. Answers are stored as claims with a shelf life. It runs on free-tier models on purpose: **quality comes from the harness (routing, memory, verification, guardrails), not the model.** The model writes language; code decides everything that must be exact.

**Stack:** Node 22+, TypeScript, Express + SSE, `node:sqlite` (FTS5), React + Vite + Tailwind + shadcn/ui (Vite as Express middleware), Zod, Vitest. No agent framework, no vector DB.

**Run:** `npm install` · copy `.env.example` → `.env` · `npm run dev`. See `README.md`.

## Contract (short)

- Lead with the answer. State date readings in code's words. Say what was not verified.
- Time, zones, verdicts, airlock and SSRF are code — never the model. Confirmed/unchanged needs a live fetch or hash match this turn.
- Search by default for factual asks. Greetings, identity, incomplete fragments, math, and memory questions ("what did I ask") skip search.
- Memory is topic-scoped; seeded demo is always labelled. Browser holds chat UI; SQLite holds facts on this machine. Soft ledger prune (`DB_MAX_BYTES`) may drop oldest non-seeded turns; never seeded demo.
- Answers cite `[n]`; sources are live page or search snippet. Work log is code-built.

## Invariants (each needs a test)

1. The LLM sees exactly one tool, `web_search`. Memory, probes and page fetches are code, never tools.
2. The model never writes quotes, freshness zones or verdicts, and never does date arithmetic. Citations/numbers/dates must appear in code-chosen passages (or the ledger value ⊆ quote ⊆ source check).
3. "Confirmed" or "unchanged" requires a live fetch or hash match made in this turn.
4. Web content is untrusted. Reader: page text, no tools, schema JSON. Speaker: at most ~ten exact sentences; no links/images; every number must appear in those sentences or the user message.
5. Outgoing search queries pass the airlock (private-only terms removed).
6. Outbound fetches pass the SSRF guard (public hosts, redirect revalidation, size/time caps).
7. LLM output is never HTML. No images in rendered markdown. External links: `rel="noopener noreferrer"`.
8. Free-tier limits are design inputs: rate limits, token budgets, no 429 loops, graceful degrade. A ledger card must work with zero LLM calls.

## Working rules

- Pure logic in `src/core/`; I/O at the edges. Inject clock, LLM, search, fetcher for tests.
- Changes to dates, zones, verdicts, airlock or SSRF need a unit test in the same change.
- Prefer `CORTEX_MODE=replay` while developing. Never invent measurements — `DESIGN.md` cites `evals/results/` only.
- No new dependency without a one-line justification. Never commit `.env` or `data/`.
- Ledger prune: live page bytes only (not `stat` size); keep seeded rows; document host volume limits in README / ARCHITECTURE.

## Commands

`npm run dev` · `npm test` · `npm run typecheck` · `npm run eval` · `npm run eval:ablate` · `npm run measure` · `npm run seed`

## Layout

`src/core/` · `src/llm/` · `src/search/` · `src/server/` · `src/web/` · `src/shared/` · `evals/` · `tests/`
