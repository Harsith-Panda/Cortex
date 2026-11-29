# DESIGN

## What it is
A chat agent with one code-owned search surface: **web search**. Answers become claims with source, quote, and shelf life — what to trust, probe, re-research. Diagrams: [ARCHITECTURE.md](./ARCHITECTURE.md).

## The bet
Groq `gpt-oss` + Tavily are free. Quality comes from the **harness**, not the model: code owns time, intent, zones, verdicts, airlock, citations; the model writes language. Ablation (`ablation.json`, synthetic): naive stamps `confirmed` without probes → **4** false confirms + **1** leak; harness → **0 / 0**.

## How it works
1. **Code time** — “Last Tuesday” → candidate dates; code emits the reading and states it in code-written answers.
2. **Ledger** — SQLite + FTS; soft live-page cap (`DB_MAX_BYTES`, ~350 MB) drops oldest non-seeded turns on a ~0.5 GB volume; seeded demo kept.
3. **Shelf life** — live/price/release/policy/stable. Green `serve` · amber `serve_and_probe` · red `probe_first` (then search only if needed).
4. **Free probes** — conditional GET + evidence hash; “changed?” probes when the row is probeable, “unchanged” needs live proof this turn.
5. **Two beats** — recheck emits a deterministic card then narrative; fresh falls back to extractive passages if the model fails.
6. **Quarantine** — reader sees page text only and returns schema JSON; speaker never sees raw pages; numbers/citations guarded.
7. **Airlock + SSRF** — private-only memory terms stripped; fetches are public-host, redirect-checked, size/time-capped.

**Paths:** `fresh`/`followup` → search → code-picked passages → speaker. `recheck` → claims → zones → card → probe → optional search → narrative. Chat/meta/recall skip search.

## Why this design
Brief: “what did I decide, and is it still true?” Claims are checkable; chat blobs are not. Free tiers forced small windows, zero-token probes. Filters aren’t a boundary (OWASP); quarantine is.

## Considered and rejected
- **Frameworks / model-native search** — a second tool breaks the one-tool contract; code already owns the sequence.
- **Vector DB / LLM date math** — FTS and code-resolved dates are exact and free; embeddings and model arithmetic cannot be checked.
- **Whole-page hashes / Electron** — an unrelated edit breaks the hash though the quote survives; a desktop shell adds weight.

## Results
Replay/synthetic on darwin/arm64, Node v22.20.0 — scripted doubles, so latency is harness overhead, not Groq/Tavily time. Live runs are opt-in (`--yes`); files in `evals/results/`.

| Suite | Result |
|---|---|
| Unit / scenarios 1–21 / degradation | **9/9** · **21/21** · **3/3** |
| Held-out first / after | **12/12** · **6/6** (after = new cases targeting the two live failures + guardrails) |
| Ablation | harness **0** false confirms/leaks vs naive **4** / **1** |
| Replay latency medians | chat **34 ms** · fresh **4 ms** · recheck **2 ms** · shortlist **3 ms** |
| Blind live | **12/12** |
| Live latency | **2 passes** (free-tier noisy; not a benchmark) |

`eval:live` and `measure:live` spend provider quota; `demo:nollm` needs no keys. Live timings are not mixed into replay numbers.

## Known limits
JS-rendered pages; geo-pricing untested; airlock is English-centric and cannot scrub the current message; demo labelled; prune frees pages for reuse, so file size may stay large — no `VACUUM` on 0.5 GB.

## With another week
**Architecture.** Make the documented paths executable: typed stage events, replay fixtures checked against live shapes, a watcher for amber/red claims. Then the split is testable.

**Minimi MCP.** Add Minimi as a second passage source — the user’s private on-device memory — behind the same guards, not a new tool. Code queries memory; exact passages carry provenance (app/window/meeting, capture time) through picker, number guard and shelf-life writer. Model sees text only; Minimi alone never yields “confirmed” or “unchanged”.

**Security.** Extend the airlock past English heuristics, including the current message; add host allowlists; fuzz the reader/speaker boundary with hostile pages. Each gets a regression test.
