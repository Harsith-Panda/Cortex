# AGENTS.md

Cortex is a chat agent with exactly one tool: web search. Every answer is stored as claims with a shelf life, so the agent knows what it can still trust, what to probe and what to re-research.

It runs on free-tier models and APIs on purpose. The bet: **answer quality is decided mostly by the harness (routing, memory, verification, guardrails), not by the model.** The model writes language; code decides everything that must be exact.

**Stack:** Node 22+, TypeScript, Express + SSE, `node:sqlite` (FTS5), React + Vite + Tailwind + shadcn/ui (Vite runs as Express middleware: one process), Zod, Vitest. No agent framework, no vector database.

**Run:** `npm install`, copy `.env.example` to `.env` and add the keys, `npm run dev`.

## Behaviour contract

- Lead with the answer. State how a date phrase was read ("Reading 'Monday' as Mon 24 Nov"). Say plainly what could not be verified and why.
- Time is resolved in code in the user's timezone (from the browser; `USER_TIMEZONE` is only a fallback). The model never does date arithmetic.
- A claim's **shelf life is how long it is served without looking again, not how long it stays true.** Zones: green (serve, stamped "as of"), amber (serve and probe in parallel), red (re-research first). A direct question about change ("changed?", "still right?") always probes, whatever the zone.
- A sent prompt can be edited: everything below it is cleared, and facts those later turns stored are removed (or older superseded facts restored). Then the new prompt is answered fresh.
- Follow-ups continue the chat: "of what?", "which year were you speaking about?", "about which topic?", "and in Mumbai?" stay on the conversation *root* (including when the root was unanswered); a short question that reuses a year or figure from this chat stays on that thread. Topic probes name the root subject in code. Memory recall matches words from answers and claims, with hyphen/space folding (`spiderman` ↔ `Spider-Man`), not only the user prompt. They are never answered as a bare dictionary lookup.
- Search by default: any factual or time-sensitive question is answered from a web search made this turn, never from model memory. Intent is decided in code (no router model): greetings, identity/small talk ("what are we?", "who are you?", "what is this?"), rewrites, arithmetic and questions about the agent skip search and answer like a normal chat; memory questions ("what did I ask", "which … earlier", "remind me", "what do you remember") are answered from the ledger and never searched; everything else searches.
- Memory is topic-scoped and updated. Every turn is tagged `answered | unanswered | recall | chat`. Facts are stored only when a sourced passage answered the question; a refusal never becomes a fact. Asking the same subject again replaces the older facts (`superseded_by`) and a code-written line says what changed (then/now). Stored claims are used only when the question is about the user's history or repeats an earlier question; unrelated memory (including seeded demo history) never shapes an answer. Chat *sessions* (titles + transcripts) live in the browser; the ledger of facts stays on the server for this machine. Deleting a chat drops both.
- Memory cues tolerate common glued typos in code (`Iast` → `I last`) so "what did I ask" still routes to recall instead of search.
- Answers read like a chat: the direct answer first, `[n]` citations after each statement, then the sources list. Each source says whether it was a **live page** (fetched this turn) or a **search snippet** (the search engine's stored copy). When the model is down, the answer is the sources' own sentences, and the UI says so.
- Every answer states what was and was not done (searches, pages read or blocked, probes, what came from memory), built from code.
- Verdicts are `confirmed_live | changed | new_since | unverifiable | gone`, decided by code from evidence.
- Seeded demo history is always labelled as seeded. When there is no record, say so and offer a fresh lookup.

## Invariants (a phase is not done until each one has a test)

1. The LLM sees exactly one tool, `web_search`. Memory, probes and page fetches are code, never tools.
2. The model never writes quotes, freshness zones or verdicts, and never does date arithmetic. On the ledger path it points at sentence ids and code checks `value ⊆ quote ⊆ source`. On the chat path code picks the passages (exact sentences) and checks that every citation, number and date the model writes appears in them.
3. "Confirmed" or "unchanged" requires a live fetch or hash match made in this turn. A cache hit, timeout or third-party page cannot produce it.
4. Web content is untrusted. The reader model receives page text but no tools and returns schema-validated JSON. The speaker model never sees raw pages: it sees at most about ten exact sentences chosen by code, labelled by source number, and it may not write links or images. Every number it writes must appear in those sentences or the user's message.
5. Every outgoing search query passes the airlock: terms that exist only in private memory are removed.
6. Every outbound page fetch passes the SSRF guard: public hosts only, redirects revalidated, size and time caps.
7. LLM output is never rendered as HTML. No images in rendered markdown. External links use `rel="noopener noreferrer"`.
8. Free-tier limits are design inputs: per-model rate limiting and token budgets, never loop on a 429, and degrade gracefully. A deterministic ledger card must work with zero LLM calls.

## Working rules

- Keep pure logic in `src/core/` and I/O at the edges. Inject the clock, LLM client, search client and fetcher so tests are deterministic.
- Any change to dates, zones, verdicts, the airlock or the SSRF guard needs a unit test in the same change.
- Develop with `CORTEX_MODE=replay` and recorded fixtures; live calls spend limited free quota. Record a fixture once.
- Never invent measurements. Numbers in `DESIGN.md` come from files in `evals/results/`.
- No new dependency without a one-line justification. Prefer simple code the author can explain line by line.
- Never commit `.env` or `data/` (the database holds private chat memory).

## Commands

`npm run dev` · `npm test` · `npm run typecheck` · `npm run eval` · `npm run eval:ablate` · `npm run measure` · `npm run seed`

## Layout

`src/core/` time, ledger, freshness, probe, airlock, reader, answer (passages, guard, writer, quality, compare), router (intent, memory, followup), speaker, orchestrator (web, recall, persist) · `src/llm/` providers, limiter, budgets · `src/search/` · `src/server/` · `src/web/` React UI · `src/shared/` event and schema types · `evals/` · `tests/`
