# DESIGN

## What it is
A chat agent with one tool, web search. Every answer is stored as claims with a source, a quote and a shelf life, so Cortex knows what it can still trust, what to probe, and what to re-research.

## The bet
Cortex runs on free models and free APIs (Groq `gpt-oss`, Tavily free). That may cost a little quality. I believe quality is mostly decided by the harness, not the model, so the harness does the work and the model does language. `evals/results/ablation.json` (synthetic, no live LLM) supports the thesis on safety, not on speed: naive and naive-big each scored **4 false confirmations** and **1 privacy leak** across 4 cases; harness-small and harness-full scored **0 / 0** across 8 cases. Assertion pass rate was **1.0** for all four. naive-big was faster than harness-small on median total time (**0 ms** vs **22 ms** local overhead) — expected, because the harness does more work.

## How it works
1. **Code resolves time.** "Last Tuesday" becomes candidate dates before any model runs; the answer states the reading.
2. **Ledger recall.** SQLite + FTS finds turns and claims; no recall tool.
3. **Shelf life, in zones.** Volatility classes (live, price, release, policy, stable). Green: serve with "as of". Amber: serve and probe in parallel. Red: re-research first. A direct "changed?" always probes. Shelf life is how long we serve without looking, not how long a fact stays true.
4. **Probes are free.** Conditional GET + evidence-region hash: no tokens, no search credits. "Unchanged" needs live proof this turn.
5. **Two beats.** Deterministic ledger card first; narrative follows. If models are rate-limited, the card still answers.
6. **Quarantine.** Reader sees page text, has no tools, returns schema-validated claims; code checks value ⊆ quote ⊆ page. Speaker never sees raw pages; a number guard checks output.
7. **Airlock.** Private-only memory terms are stripped from outbound queries. Fetches go through an SSRF guard.

### Architecture

The browser talks to one Express process over SSE. Code owns routing, memory, probes and guards; models only write language (and the reader only extracts schema-validated claims on the ledger path). Search is the sole tool surface the system exposes — never memory or fetch as LLM tools.

```mermaid
flowchart TB
  subgraph ui [Browser]
    React[React UI]
    Sessions[localStorage sessions]
  end

  subgraph server [Express · one process]
    SSE["/api/chat SSE"]
    Orch[Orchestrator handleTurn]
    subgraph harness [Harness · code decides]
      Time[Time resolver]
      Intent[Intent heuristics]
      Ledger[(SQLite FTS ledger)]
      Zones[Freshness zones]
      Probe[Probe · GET + hash]
      Airlock[Airlock]
      SSRF[SSRF fetch guard]
      Passages[Passage picker]
      Guard[Number / citation guard]
    end
    subgraph models [LLM · language only]
      Reader[Reader · schema JSON]
      Speaker[Speaker]
    end
    Search[Tavily search]
  end

  React --> SSE --> Orch
  Sessions -.-> React
  Orch --> Time --> Intent
  Intent --> Ledger
  Intent --> Zones --> Probe
  Orch --> Airlock --> Search
  Search --> SSRF
  SSRF --> Passages
  Passages --> Speaker
  SSRF -.-> Reader
  Reader --> Guard
  Speaker --> Guard
  Guard --> SSE
  Probe --> Ledger
  Orch --> Ledger
```

### Prompt flow

Every prompt hits the same entry (`handleTurn`). Intent is chosen in code (no router model). Then the turn takes one of the paths below.

```mermaid
flowchart TD
  Q[User prompt] --> Edit{Edit earlier turn?}
  Edit -->|yes| Truncate[Truncate chat + rewind facts]
  Edit -->|no| TimeRead[Resolve date phrases]
  Truncate --> TimeRead
  TimeRead --> Route[heuristicIntent]

  Route -->|chat / meta| Chat[Code reply · no search]
  Route -->|recall| Recall[Ledger recall · no search]
  Route -->|fresh / followup| Web[Chat path · webAnswer]
  Route -->|recheck| LedgerPath[Ledger path]

  Chat --> Done[SSE: card → narrative → work log → done]
  Recall --> Done

  Web --> Air[Airlock query]
  Air --> TV[Search]
  TV --> Fetch[Fetch pages · SSRF]
  Fetch --> Pick[Code picks ≤10 passages]
  Pick --> Speak[Speaker + guard / extractive fallback]
  Speak --> Save[Persist on-topic facts]
  Save --> Done

  LedgerPath --> Load[Load claims by date / topic]
  Load --> Zone[Zone: green / amber / red]
  Zone --> Probing[Probe stored pages]
  Probing --> Gap[Search gaps if needed]
  Gap --> Card[Emit ledger card]
  Card --> Narrate[Speaker from rows]
  Narrate --> Done
```

**Chat path** (`fresh` / `followup`): search → fetch → code-chosen passages → one speaker call → citation/number guard. No reader model. A snippet never yields `confirmed_live`.

**Ledger path** (`recheck`, dated sample prompts): load stored claims → zones → free probes → optional airlocked search → card first, then narrative. Reader only when extracting new claims from pages.

```mermaid
sequenceDiagram
  participant U as User
  participant O as Orchestrator
  participant C as Code harness
  participant S as Search
  participant L as LLM speaker
  participant DB as Ledger

  U->>O: prompt + timezone
  O->>C: resolve time + intent
  alt chat / recall
    C->>DB: read if recall
    C-->>U: answer (0–1 LLM)
  else fresh / followup
    C->>C: airlock query
    C->>S: web_search
    S-->>C: hits
    C->>C: SSRF fetch + pick passages
    C->>L: speak from passages only
    L-->>C: draft
    C->>C: guard numbers + citations
    C->>DB: save on-topic facts
    C-->>U: answer + sources + work log
  else recheck
    C->>DB: load claims
    C->>C: zone + probe hashes
    C->>S: gap search if needed
    C->>L: narrate from rows
    C-->>U: card then narrative
  end
```

## Why this design
The brief's questions are "what did I decide, and is it still true" — claims with quotes and hashes are checkable; chat text is not. Free-tier limits forced token budgets, evidence-region reads and zero-token paths. The model does language; code does dates, zones, verdicts and quotes. Filters are not a security boundary (OWASP); quarantine is.

## Considered and rejected
Agent frameworks · vector DB · model-native web search · LLM date math · whole-page hashes · Electron.

## Results
From `evals/results/` on darwin/arm64, Node v22.20.0. **Replay/synthetic only** (scripted doubles + local fixture server) — not live Groq/Tavily latency.

| Suite | Result | File |
|---|---|---|
| Unit coverage (L1) | **9 / 9** | `unit-coverage.json` |
| Scenarios 1–21 | **21 / 21** | `scenarios.json` |
| Degradation | **3 / 3** | `degradation.json` |
| Held-out first | **12 / 12** | `heldout-first.json` |
| Held-out after | **12 / 12** (placeholder = first until a real post-fix re-run) | `heldout-after.json` |
| Ablation | harness **0** false confirms / leaks vs naive **4** / **1** | `ablation.json` |

Latency medians (`latency.json`, harness overhead): chat **34 ms**; fresh search **4 ms**; recheck **2 ms**; shortlist recheck **3 ms**. Card medians **0–2 ms**. Live network/model time will be higher.

## Known limits
JS-rendered or geo-priced pages; first-party detection is heuristic; the airlock is heuristic and English-centric (it cannot protect what the user types in the current message); seeded demo history is labelled as seeded.

## With another week
Minimi MCP as claim source, background watcher with adaptive cadence, headless rendering for JS-only pages, a second search provider, a judge model from another family, evals from real conversations.
