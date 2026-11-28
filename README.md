# Cortex

A chat agent with **one tool: web search**. Answers are stored as claims with a shelf life, then probed or re-researched when they age. Free models on purpose — the harness (routing, memory, verification, airlock) does the exact work; the model writes the words.

Read [DESIGN.md](./DESIGN.md) (one-page: how / why / rejected / next week + results). Full harness diagrams and prompt flow: [ARCHITECTURE.md](./ARCHITECTURE.md). Invariants: [AGENTS.md](./AGENTS.md).

## Free keys (no credit card)

| Key | Sign up | Free tier (approx.) |
|---|---|---|
| `GROQ_API_KEY` | [console.groq.com](https://console.groq.com) | ~30 RPM, 1,000 RPD, 8K TPM per model |
| `TAVILY_API_KEY` | [app.tavily.com](https://app.tavily.com) | 1,000 credits / month |

Optional: [Google AI Studio](https://aistudio.google.com) (`GEMINI_API_KEY`) as a fallback — free-tier prompts may be used to improve Google products, so keep private data off that path. `EXA_API_KEY` is an optional second search provider.

## Three commands

```bash
npm install
cp .env.example .env   # paste GROQ_API_KEY and TAVILY_API_KEY
npm run dev            # http://127.0.0.1:3000
```

Needs **Node 22+**. First boot with `CORTEX_SEED=1` (default) writes clearly labelled demo history so recall questions work.

Offline / no keys: set `CORTEX_MODE=replay` in `.env` and use recorded fixtures (`npm test`, `npm run eval`).

## What to ask first

The empty screen lists three starter prompts. Try them in order:

1. **On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?** — ledger THEN/NOW for the seeded shortlist, then a live check.
2. **What did I ask you on 3 November? Is your answer still correct today?** — date reading + memory, then a re-check.
3. **Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?** — ambiguous Tuesday windows; topic picks the Neon ask.

Then chat normally: news, prices, “what did I ask about X?”, “is that still right?”. Greetings and “who are you?” stay in chat (no search).

## Useful scripts

`npm test` · `npm run typecheck` · `npm run eval` · `npm run eval:ablate` · `npm run measure` · `npm run seed`

## Live evidence (opt-in)

| Command | What it proves | Cost |
|---|---|---|
| `npm run demo:nollm` | The three brief prompts through the real harness with **zero successful model calls**. Prints the ledger cards and work logs; exits non-zero if a card needs a model. | No keys, no network |
| `npm run eval:live -- --yes` | 12 blind live cases (`evals/cases/blind.ts`) against real Groq + Tavily. Writes redacted, bounded transcripts to `evals/results/live-blind.json`. | Real quota; requires `GROQ_API_KEY` + `TAVILY_API_KEY` |
| `npm run measure:live -- --yes [--passes=2]` | Card vs first-token vs total latency from real SSE events. Writes `evals/results/latency-live.json`. | Real quota |

Both live commands refuse to run without `--yes`. The blind set was written after the harness was frozen and is never used to tune prompts, zones or guards; report its real number even when it is ugly. When the blind set finds a real defect, record the root cause in `evals/results/live-blind-triage.md`, fix the harness, add a deterministic regression test, and re-run — never silently edit the old result. Without keys, `CORTEX_MODE=replay` plus `npm test` / `npm run eval` stay hermetic.
