# Architecture

Companion to the one-page [DESIGN.md](./DESIGN.md). This file is the full harness map: layers, prompt routing, and sequence per path.

**Thesis:** the model proposes language; **code disposes** — time, intent, memory, zones, probes, airlock, SSRF, passage selection, citations, and numbers.

---

## System map

One Express process serves the React UI (Vite middleware) and `/api/chat` over SSE. Browser sessions hold transcripts; the SQLite ledger on the server holds facts for this machine.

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

| Piece | Role |
|---|---|
| Time resolver | Phrases → candidate local dates; never LLM arithmetic |
| Intent heuristics | `chat` / `meta` / `recall` / `fresh` / `followup` / `recheck` — no router model |
| Ledger | Turns + claims + FTS; seeded demo labelled; soft prune under `DB_MAX_BYTES` |
| Zones + probe | Shelf life; free re-check via hash / conditional GET |
| Airlock | Strip terms that exist only in private memory |
| SSRF guard | Public hosts, redirect revalidation, size/time caps |
| Passages | ≤ ~10 exact sentences for the speaker (chat path) |
| Reader | Ledger/extract path only; schema JSON; no tools |
| Speaker | Language only; guarded for numbers and `[n]` citations |
| Search | Sole external tool surface (`web_search`) |

---

## Prompt flow

Every message enters `handleTurn`. Optional edit truncates the thread and rewinds facts. Date phrases are resolved, then intent routes the turn.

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

### Chat path (`fresh` / `followup`)

Used for ordinary factual questions and continuations (“and in Mumbai?”).

1. Build query (code); run **airlock**.
2. **Search** (Tavily); **fetch** top hits under SSRF.
3. **Passages** chosen in code (exact sentences, topic-ranked) — no reader model on this path.
4. **One speaker** call; **guard** citations and numbers; else extractive fallback (sources’ own sentences).
5. Persist **on-topic** facts only; refusals are not stored as truth.
6. Label sources as **live page** vs **search snippet**. Snippets never produce `confirmed_live`.

### Ledger path (`recheck`)

Used for the sample “still right / changed since” prompts and hash-backed claims.

1. Load claims by date window and/or topic (shortlist stays on CRM entities).
2. Apply **zones**; **probe** pages with evidence hash when possible (zero tokens).
3. **Gap search** if shipped/pricing/unverifiable needs it (airlocked).
4. Stream **ledger card** first, then narrate from rows.
5. Reader runs only when extracting new claims from page text.

### Chat / recall

Greetings, identity, incomplete fragments, arithmetic → code replies, no search.  
“What did I ask…?” → ledger only, never searched.

---

## Sequence (one turn)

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

---

## Ledger size (prune)

SQLite lives at `DB_PATH` (default `./data/cortex.db`; on Railway typically a volume mount such as `/data/cortex.db`).

| Knob | Default | Meaning |
|---|---|---|
| `DB_MAX_BYTES` | `350000000` (~350 MB) | Soft cap on **live** bytes: `(page_count − freelist_count) × page_size` |
| Trigger | over the cap | After boot and after each `/api/chat` |
| Action | delete oldest `seeded = 0` turns (+ claims/probes) | Batches of 8, until live size ≤ **75%** of the cap (~260 MB) |
| Protected | `seeded = 1` demo turns | Never pruned |

**Why live bytes, not `stat` file size?** `DELETE` returns pages to SQLite’s freelist for reuse; the file often stays large. `VACUUM` would need a second full copy of the DB and can fail on a tight volume, so the cap is enforced on pages still in use. New writes reuse free pages. `DB_MAX_BYTES=0` disables pruning.

**Hosting note:** a **0.5 GB** volume → prune at **~350 MB** leaves headroom under ~0.4–0.5 GB. Set `HOST=0.0.0.0` on Railway/Fly/Render. Browser `localStorage` sessions are separate from this ledger.

Implementation: `src/core/ledger/prune.ts` (`pruneLedgerIfNeeded`), called from `src/server/index.ts` (boot) and `src/server/app.ts` (after each chat).

---

## Layout (code)

| Area | Responsibility |
|---|---|
| `src/core/time` | Clock, zones, phrase → windows |
| `src/core/router` | Intent, memory cues, follow-ups, chat replies |
| `src/core/ledger` | SQLite, FTS, truncate, recall, **prune** |
| `src/core/freshness` | Volatility, zones, probe, verdicts |
| `src/core/airlock` | Query scrubbing |
| `src/core/answer` | Passages, guard, writer |
| `src/core/orchestrator` | `handleTurn`, web, research, narrate, persist |
| `src/search` | Tavily, fetch, SSRF |
| `src/llm` | Providers, limiter, budgets, replay |
| `src/web` | React UI, SSE client, sessions |
| `evals/` | Scenarios, ablation, latency → `evals/results/` |

Invariants and working rules: [AGENTS.md](./AGENTS.md). Measured claims: [DESIGN.md](./DESIGN.md) ↔ `evals/results/`.
