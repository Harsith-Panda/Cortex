# DESIGN

## What it is
A chat agent with one tool: **web search**. Answers become claims with a source, quote, and shelf life — so Cortex knows what to trust, what to probe, and what to re-research.

Full diagrams and path detail: [ARCHITECTURE.md](./ARCHITECTURE.md).

## The bet
Free models (Groq `gpt-oss`) + free search (Tavily). Quality comes mostly from the **harness**, not the model: code decides time, intent, zones, verdicts, airlock, and citations; the model writes language.

Ablation (`evals/results/ablation.json`, synthetic): naive/naive-big → **4** false confirms + **1** privacy leak; harness-small/full → **0 / 0**. naive-big was faster locally (**0 ms** vs **22 ms**) — expected; the harness does more work.

## How it works
1. **Time in code** — “Last Tuesday” → candidate dates; the answer states the reading.
2. **Ledger** — SQLite + FTS; no recall tool. Soft size cap (`DB_MAX_BYTES`, default ~350 MB live pages) drops oldest non-seeded turns so a ~0.5 GB volume stays clear; seeded demo is kept.
3. **Shelf life** — live / price / release / policy / stable. Green serve · amber serve+probe · red re-research. “Changed?” always probes.
4. **Free probes** — conditional GET + evidence hash. “Unchanged” needs live proof this turn.
5. **Two beats** — deterministic card first, then narrative (card still works if models are down).
6. **Quarantine** — reader: page text, no tools, schema JSON; speaker never sees raw pages; number/citation guard.
7. **Airlock + SSRF** — private-only memory terms stripped from queries; public hosts only on fetch.

**Paths:** `fresh`/`followup` → search → code-picked passages → speaker. `recheck` → load claims → zones → probe → optional search → card then narrative. Chat/recall skip search.

## Why this design
The brief is “what did I decide, and is it still true?” Claims are checkable; chat blobs are not. Free-tier limits forced small evidence windows and zero-token probes. Filters aren’t a security boundary (OWASP); quarantine is.

## Considered and rejected
Agent frameworks · vector DB · model-native web search · LLM date math · whole-page hashes · Electron.

## Results
Replay/synthetic on darwin/arm64, Node v22.20.0 — not live Groq/Tavily latency. Sources under `evals/results/`.

| Suite | Result |
|---|---|
| Unit (L1) / scenarios 1–21 / degradation | **9/9** · **21/21** · **3/3** |
| Held-out first / after | **12/12** · **12/12** (after = placeholder copy of first) |
| Ablation | harness **0** false confirms/leaks vs naive **4** / **1** |
| Latency medians (harness overhead) | chat **34 ms** · fresh **4 ms** · recheck **2 ms** · shortlist **3 ms** |

Blind live eval (`npm run eval:live -- --yes`), live latency (`npm run measure:live -- --yes`) and the zero-model demo (`npm run demo:nollm`) are opt-in. No live numbers are claimed here until a real run writes `evals/results/live-blind.json` / `latency-live.json`.

## Known limits
JS-rendered / geo-priced pages; heuristic first-party + English-centric airlock (can’t scrub the current message); seeded demo is labelled; ledger prune frees *pages* for reuse (file size may not shrink without a manual `VACUUM` on a larger disk).

## With another week
Minimi MCP as claim source · background watcher · headless JS pages · second search provider · cross-family judge · evals from real chats.
