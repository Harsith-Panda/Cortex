# Cortex

A chat agent with **one tool: web search**. Answers are stored as claims with a shelf life, then probed or re-researched when they age. Free models on purpose — the harness (routing, memory, verification, airlock) does the exact work; the model writes the words.

Read [DESIGN.md](./DESIGN.md) for architecture (Mermaid diagrams of the harness and prompt flow), rejected options, and measured results. See [AGENTS.md](./AGENTS.md) for invariants.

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
