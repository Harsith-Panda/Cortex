/**
 * The three starter prompts from the brief — UI, seed, and tests share this list.
 * Demo "today" is Sat 28 Nov 2026; history was prepared yesterday (Fri 27 Nov).
 */
export const DEMO_TODAY_ISO = "2026-11-28T12:00:00.000Z";
/** When the seeded pack was written (yesterday relative to DEMO_TODAY). */
export const DEMO_SEEDED_ON = "2026-11-27";

export const SAMPLE_PROMPTS = [
  "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?",
  "What did I ask you on 3 November? Is your answer still correct today?",
  "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?",
] as const;

/** Past user asks that the sample prompts recheck (seeded on the resolved dates). */
export const SAMPLE_PAST = {
  monday: "Shortlist 5 CRM tools for a 20-person sales team.",
  november: "What does the Neon Launch plan cost?",
  tuesday: "What does Postgres hosting on Neon cost?",
} as const;
