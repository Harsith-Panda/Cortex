import { afterEach, describe, expect, it } from "vitest";
import { openLedger } from "../src/core/ledger/db";
import { backfillMemory } from "../src/core/ledger/backfill";
import { insertTurn } from "../src/core/ledger/recall";
import { insertRecordedClaim } from "../src/core/freshness/store";
import { memoryStats } from "../src/core/ledger/list";
import { looksUnanswered, onTopic } from "../src/core/answer/quality";
import { handleTurn } from "../src/core/orchestrator/turn";
import { heuristicIntent } from "../src/core/router/intent";
import { fold, termIn } from "../src/core/ledger/match";
import { followupQuery, planFollowup, refersToPriorFact, isFollowup, TOPIC_PROBE } from "../src/core/router/followup";
import { memoryAsk, normalizeMemoryCue, statedFact, subjectText } from "../src/core/router/memory";
import type { Clock } from "../src/core/time/clock";
import type { FetchDeps } from "../src/search/fetch";
import type { SearchClient, SearchResult } from "../src/search/tavily";
import type { CortexEvent } from "../src/shared/events";

const ZONE = "Asia/Kolkata";
const START = "2026-11-28T00:15:00.000Z";
const databases: Array<{ close: () => void }> = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

describe("intent: search by default, memory only on a memory cue", () => {
  const cases: Array<[string, string]> = [
    // plain subjects, with or without a question mark, are searches
    ["CM of Tamil Nadu", "fresh"],
    ["cm of tamil nadu", "fresh"],
    ["Delhi weather", "fresh"],
    ["iphone 17 price in india", "fresh"],
    ["who is the PM of India", "fresh"],
    ["Tell me about the Mars rover", "fresh"],
    ["best CRM for a small team", "fresh"],
    ["Why is the sky blue?", "fresh"],
    ["Hey, what's the AQI of Delhi?", "fresh"],
    ["summarize the latest news on OpenAI", "fresh"],
    ["compare Neon and Supabase pricing", "fresh"],
    ["Is it true that Bitcoin hit 100k?", "fresh"],
    // memory questions, in many phrasings
    ["What did I ask about Tamil Nadu?", "recall"],
    ["Which state CM did I ask about earlier", "recall"],
    ["What all did I ask today?", "recall"],
    ["did I ask you about the weather", "recall"],
    ["What was my last question?", "recall"],
    ["remind me what we discussed", "recall"],
    ["what did you tell me about Postgres hosting", "recall"],
    ["list my previous questions", "recall"],
    ["show me my history", "recall"],
    ["do you remember what I asked yesterday", "recall"],
    ["what do you remember about me", "recall"],
    ["Have I asked about iPhone before?", "recall"],
    // memory plus a check on whether it still holds
    ["What did I ask about Tamil Nadu earlier? Is it still correct?", "recheck"],
    ["Has the CRM pricing I asked about changed since?", "recheck"],
    ["Is that still correct?", "recheck"],
    ["has it changed since I asked?", "recheck"],
    // continuations of the chat
    ["and in Mumbai?", "followup"],
    ["what about the price?", "followup"],
    ["tell me more", "followup"],
    ["Who is he?", "followup"],
    ["of what?", "followup"],
    ["of what", "followup"],
    ["for which year are you speaking about previously?", "followup"],
    ["which year were you talking about?", "followup"],
    ["what do you mean?", "followup"],
    ["why?", "followup"],
    ["how so?", "followup"],
    ["Which start at 1962?", "fresh"], // without thread context — standalone
    ["What did I ask about in Marvel", "recall"],
    ["whom did I ask from Marvel", "recall"],
    // small talk and the agent (never search / never passage-clarify)
    ["hello", "chat"],
    ["thanks!", "chat"],
    ["2 + 2", "chat"],
    ["who are you", "meta"],
    ["what can you do", "meta"],
    ["what are we?", "meta"],
    ["what are we ?", "meta"],
    ["Who are we?", "meta"],
    ["what is this?", "chat"],
    ["what is", "chat"],
    ["who is the", "chat"],
    ["how are you", "chat"],
  ];
  for (const [text, intent] of cases) {
    it(`routes "${text}" to ${intent}`, () => {
      const routed = heuristicIntent(text);
      expect(routed.intent).toBe(intent);
      expect(routed.confidence).toBeGreaterThanOrEqual(0.8);
    });
  }

  it("takes the subject out of a memory question", () => {
    expect(memoryAsk("Which state CM did I ask about earlier")).toEqual({ kind: "topic", terms: ["state", "cm"] });
    expect(memoryAsk("What all did I ask today?")).toEqual({ kind: "list", terms: [] });
    expect(memoryAsk("what do you remember about me")).toEqual({ kind: "summary" });
    expect(memoryAsk("CM of Tamil Nadu")).toBeNull();
    expect(memoryAsk("What did I ask on 3 November?", ["3 November"])).toEqual({ kind: "list", terms: [] });
    expect(statedFact("Remember that my team has 20 people")).not.toBeNull();
    expect(statedFact("what is the weather")).toBeNull();
    expect(subjectText("Has Neon changed pricing since Monday?")).toBe("neon pricing");
  });

  it("repairs glued typos so memory cues still match (Iast → I last)", () => {
    expect(normalizeMemoryCue("What did Iast ask about spider?")).toBe("What did I last ask about spider?");
    expect(normalizeMemoryCue("What Idid ask about Tamil Nadu")).toBe("What I did ask about Tamil Nadu");
    expect(normalizeMemoryCue("What did last ask about spider?")).toBe("What did I last ask about spider?");
    expect(memoryAsk("What did Iast ask about spider?")).toEqual({ kind: "topic", terms: ["spider"] });
    expect(memoryAsk("What did last ask about spider?")).toEqual({ kind: "topic", terms: ["spider"] });
    expect(heuristicIntent("What did Iast ask about spider?").intent).toBe("recall");
    // Unrelated "IAST" company questions without a memory cue still search.
    expect(memoryAsk("What is IAST security testing?")).toBeNull();
  });
});

describe("chat vs follow-up edge cases", () => {
  it("does not treat identity questions as follow-ups even with thread context", () => {
    const ctx = "What is this?\nThe provided passages only define tools that identify objects.";
    expect(isFollowup("what are we?", ctx)).toBe(false);
    expect(heuristicIntent("what are we?", [], ctx).intent).toBe("meta");
    expect(heuristicIntent("what is this?", [], ctx).intent).toBe("chat");
    // Real clarifiers still continue the thread.
    expect(isFollowup("of what?", ctx)).toBe(true);
    expect(isFollowup("tell me more", ctx)).toBe(true);
  });
});

describe("follow-ups", () => {
  it("swaps the place or name instead of gluing two questions together", () => {
    expect(followupQuery("Delhi weather", "and in Mumbai?")).toBe("Mumbai weather");
    expect(followupQuery("CM of Tamil Nadu", "what about Karnataka?")).toBe("CM of Karnataka");
    expect(followupQuery("weather in Chennai", "and in mumbai")).toBe("weather in mumbai");
    expect(followupQuery("Who is the CM of Tamil Nadu?", "how about Kerala?")).toBe("Who is the CM of Kerala?");
    // another attribute of the same thing: the two are joined by the caller
    expect(followupQuery("Neon pricing", "what about the price?")).toBeNull();
    expect(followupQuery("Delhi weather", "tell me more")).toBeNull();
  });

  it("classifies clarify vs swap vs extend", () => {
    expect(planFollowup("future of the tech industry", "of what?")).toEqual({ kind: "clarify" });
    expect(planFollowup("future of the tech industry", "for which year are you speaking about previously?")).toEqual({ kind: "clarify" });
    expect(planFollowup("Delhi weather", "and in Mumbai?")).toEqual({ kind: "swap", query: "Mumbai weather" });
    expect(planFollowup("Neon pricing", "what about the price?")).toEqual({ kind: "extend" });
    expect(planFollowup(null, "of what?")).toBeNull();
  });
});

describe("what memory keeps", () => {
  it("keeps a refusal as a question but never as facts", () => {
    expect(looksUnanswered("The excerpts you provided do not contain any mention of a state or its chief minister. [1]")).toBe(true);
    expect(looksUnanswered("I don’t have any of the provided passages that mention Mumbai’s weather. [2]")).toBe(true);
    expect(looksUnanswered("I can't determine which state from these passages.")).toBe(true);
    expect(looksUnanswered("Joseph Vijay is the Chief Minister of Tamil Nadu. [1]")).toBe(false);
    expect(looksUnanswered("No, Messi did not win. Argentina lost 2-1 [1].")).toBe(false);
    const passages = [{ text: "Delhi AQI is 312, Very Poor." }, { text: "Apply now for open jobs at any time." }];
    expect(onTopic("AQI of Delhi", passages)).toEqual([passages[0]]);
    // Year-compare: subject words like "difference/education/system" may be missing; both years still mark on-topic.
    const years = [{ text: "In 2026 classrooms use AI tools that did not exist in 2000." }];
    expect(onTopic("what is the difference between the education system of 2000 and 2026", years)).toEqual(years);
  });

  it("saves facts, supersedes them when the subject is asked again, and shows what changed", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    const first = await run(db, clock, "CM of Tamil Nadu", search("M. K. Stalin is the Chief Minister of Tamil Nadu."), speaker());
    const firstLog = workLog(first);
    expect(firstLog.memory).toMatchObject({ outcome: "answered", saved: 1, replaced: 0 });
    expect(count(db, "claims WHERE superseded_by IS NULL")).toBe(1);

    clock.advance(3_600_000);
    // The same words again are a new search, not a memory lookup.
    const again = await run(db, clock, "CM of Tamil Nadu", search("Joseph Vijay is the Chief Minister of Tamil Nadu."), speaker());
    expect(intentOf(again)).toBe("fresh");
    const text = doneText(again);
    expect(text).toContain("You asked this before");
    expect(text).toContain("differs");
    expect(text).toContain("joseph vijay");
    expect(workLog(again).memory).toMatchObject({ outcome: "answered", saved: 1, replaced: 1, unchanged: 0 });
    expect(count(db, "claims WHERE superseded_by IS NULL")).toBe(1);
    expect(count(db, "claims")).toBe(2);
    const current = db.prepare("SELECT value FROM claims WHERE superseded_by IS NULL").get() as { value: string };
    expect(current.value).toContain("Vijay");

    clock.advance(60_000);
    const same = await run(db, clock, "who is the cm of tamil nadu", search("Joseph Vijay is the Chief Minister of Tamil Nadu."), speaker());
    expect(doneText(same)).toContain("replaces a name or figure");
    expect(workLog(same).memory).toMatchObject({ replaced: 1, unchanged: 1 });
  });

  it("does not store a non-answer, and a later recall says there is no record", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    const refusal = async (role: string) => role === "speaker"
      ? { ok: true as const, text: "The excerpts do not contain any mention of a chief minister. [1]" }
      : { ok: false as const };
    const events = await run(db, clock, "Which state CM", search("Apply for jobs at any time. Hiring now."), refusal);
    expect(workLog(events).memory).toMatchObject({ outcome: "unanswered", saved: 0 });
    expect(count(db, "claims")).toBe(0);

    const search2 = search("unused");
    const recall = await run(db, clock, "Which state CM did I ask about earlier", search2, speaker());
    expect(search2.calls).toBe(0);
    const miss = recall.find((event) => event.event === "no_record");
    expect(miss && miss.event === "no_record" && miss.search).toBe("state cm");
    expect(doneText(recall)).toContain("I don't have a record");
  });
});

describe("old rows", () => {
  it("tags recall turns and hides facts that were stored from a refusal", () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const at = new Date(START);
    const turn = (role: "user" | "assistant", text: string, intent: "fresh" | "recall") =>
      insertTurn(db, { threadId: "old", role, text, at, timeZone: ZONE, intent, seeded: false });
    turn("user", "Which state CM", "fresh");
    const reply = turn("assistant", "The excerpts do not contain any mention of a state. [1]", "fresh");
    insertRecordedClaim(db, {
      turnId: reply, entity: "indeed.com", attribute: "state", value: "Apply now", quote: "Apply now", sourceUrl: "https://indeed.com",
      sourceDomain: "indeed.com", firstParty: false, observedAt: at, volatility: "stable", trustS: 1, shelfS: 1, evidenceHash: null, evidenceNorm: null,
    });
    turn("user", "What did I ask earlier", "recall");
    expect(backfillMemory(db)).toEqual({ retagged: 1, discarded: 1 });
    expect(memoryStats(db)).toMatchObject({ questions: 1, unanswered: 1, facts: 0 });
    expect(backfillMemory(db)).toEqual({ retagged: 0, discarded: 0 });
  });
});


describe("topic probes and fuzzy recall", () => {
  it("detects topic probes even when years are attached", () => {
    const q = "about which topic the year 2000 and 2026 is mentioned about ?";
    expect(TOPIC_PROBE.test(q)).toBe(true);
    expect(isFollowup(q, "education system 2000 2026")).toBe(true);
    expect(planFollowup("what is the difference between education 2000 and 2026", q, "education 2000 2026")).toEqual({ kind: "clarify" });
  });

  it("folds Spider-Man / spiderman for matching", () => {
    expect(fold("Spider-Man")).toBe("spiderman");
    expect(fold("spider man")).toBe("spiderman");
    expect(termIn("Peter Parker is Spider-Man in Marvel comics", "spiderman")).toBe(true);
    expect(termIn("Peter Parker is Spider-Man in Marvel comics", "marvel")).toBe(true);
  });

  it("answers a topic probe with the root subject, without searching", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    await run(
      db,
      clock,
      "what is the difference between the education system of 2000 and 2026",
      search("In 2026 classrooms use AI tools that did not exist in 2000."),
      speaker(),
      "edu",
    );
    clock.advance(60_000);
    const probe = search("The 26-year time gap between 2000 and 2026 is exact.");
    const events = await run(
      db,
      clock,
      "about which topic the year 2000 and 2026 is mentioned about ?",
      probe,
      speaker(),
      "edu",
    );
    expect(probe.calls).toBe(0);
    expect(intentOf(events)).toBe("followup");
    expect(doneText(events).toLowerCase()).toContain("education");
    expect(doneText(events).toLowerCase()).not.toContain("26-year");
    expect(doneText(events)).toContain("Continuing from");
  });

  it("finds Peter Parker when asked about spiderman without a hyphen", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    await run(
      db,
      clock,
      "Who is Peter Parker?",
      search("Peter Parker is the fictional alter-ego of Spider-Man, introduced in Marvel comics in 1962."),
      speaker(),
      "sp",
    );
    clock.advance(60_000);
    const probe = search("unused");
    const events = await run(db, clock, "What did I ask about spiderman?", probe, speaker(), "sp");
    expect(probe.calls).toBe(0);
    expect(intentOf(events)).toBe("recall");
    expect(doneText(events)).toContain("Who is Peter Parker?");
    expect(doneText(events).toLowerCase()).not.toContain("nothing recorded");
  });
});

describe("context-aware follow-ups and answer-side recall", () => {
  it("treats a year from the recent thread as a follow-up, not a fresh search", () => {
    const ctx = "Who is Doctor Doom?\nIt first appeared in 1962.";
    expect(refersToPriorFact("Which start at 1962?", ctx)).toBe(true);
    expect(refersToPriorFact("What first appeared at 1962?", ctx)).toBe(true);
    expect(isFollowup("Which start at 1962?", ctx)).toBe(true);
    expect(isFollowup("Which start at 1962?")).toBe(false);
    expect(planFollowup("Who is Doctor Doom", "Which start at 1962?", ctx)).toEqual({ kind: "clarify" });
    // Unrelated new topic stays fresh even if the chat has history.
    expect(refersToPriorFact("AQI of Delhi", ctx)).toBe(false);
    expect(isFollowup("AQI of Delhi", ctx)).toBe(false);
  });

  it("stays on Doctor Doom when asking which thing started in 1962", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    const smart = async (role: "router" | "reader" | "speaker", messages: Array<{ content: string }> = []) => {
      if (role !== "speaker") return { ok: false as const };
      const blob = messages.map((message) => message.content).join("\n");
      if (/1962|year|start|appear/i.test(blob) && /doom/i.test(blob)) {
        return { ok: true as const, text: "Doctor Doom first appeared in 1962 [1]" };
      }
      if (/doctor doom|victor/i.test(blob)) {
        return { ok: true as const, text: "Doctor Doom is a Marvel Comics supervillain who first appeared in 1962 [1]" };
      }
      const line = messages.at(-1)?.content.match(/\[1\] ([^\n]+)/)?.[1];
      return line ? { ok: true as const, text: `${line} [1]` } : { ok: false as const };
    };
    await run(
      db, clock, "Who is Doctor Doom",
      search("Doctor Doom is a Marvel Comics supervillain who first appeared in Fantastic Four in 1962."),
      smart, "doom",
    );
    clock.advance(60_000);
    await run(db, clock, "What year it started first?", search("unused"), smart, "doom");
    clock.advance(60_000);
    const sealProbe = search("The Navy SEALs were founded on January 1, 1962.");
    const again = await run(db, clock, "Which start at 1962?", sealProbe, smart, "doom");
    expect(sealProbe.calls).toBe(0);
    expect(intentOf(again)).toBe("followup");
    expect(doneText(again).toLowerCase()).toContain("doom");
    expect(doneText(again).toLowerCase()).not.toContain("navy");
    expect(doneText(again)).toContain("Continuing from “Who is Doctor Doom”");
  });

  it("recalls a question when the topic word appeared only in the answer", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    await run(
      db, clock, "Who is Doom",
      search("Doctor Doom is a Marvel Comics supervillain and ruler of Latveria."),
      speaker(), "marvel-mem",
    );
    clock.advance(60_000);
    const probe = search("unused");
    const events = await run(db, clock, "What did I ask about in Marvel", probe, speaker(), "marvel-mem");
    expect(probe.calls).toBe(0);
    expect(intentOf(events)).toBe("recall");
    expect(doneText(events)).toContain("Who is Doom");
    expect(doneText(events).toLowerCase()).toMatch(/marvel/);
  });
});

describe("conversation flow", () => {
  it("answers 'of what?' and 'which year… previously?' from the previous reply, without searching", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    const first = search("AI will reshape the tech industry over the next five years through 2030.");
    await run(db, clock, "what do you think about the future of the tech industry?", first, speaker(), "flow");
    clock.advance(60_000);

    const yearProbe = search("In February 2019 something happened.");
    const year = await run(db, clock, "for which year are you speaking about previously?", yearProbe, speaker(), "flow");
    expect(yearProbe.calls).toBe(0);
    expect(intentOf(year)).toBe("followup");
    expect(doneText(year).toLowerCase()).not.toContain("2019");
    expect(doneText(year)).toMatch(/2030|five years|next/i);
    expect(workLog(year).memoryNote ?? "").toContain("continuing");

    clock.advance(60_000);
    const ofProbe = search("Of is a preposition that shows a relationship.");
    const ofWhat = await run(db, clock, "of what?", ofProbe, speaker(), "flow");
    expect(ofProbe.calls).toBe(0);
    expect(intentOf(ofWhat)).toBe("followup");
    expect(doneText(ofWhat).toLowerCase()).not.toContain("preposition");
    expect(doneText(ofWhat).toLowerCase()).toMatch(/tech|industry|ai|year|2030|five/);
  });

  it("keeps the root topic across several clarify hops", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    // Speaker that can answer clarify from the conversation thread / root answer.
    const smart = async (role: "router" | "reader" | "speaker", messages: Array<{ content: string }> = []) => {
      if (role !== "speaker") return { ok: false as const };
      const blob = messages.map((message) => message.content).join("\n");
      if (/about which topic|about what/i.test(blob) && /tech industry|future of the tech/i.test(blob)) {
        return { ok: true as const, text: "The topic is the future of the tech industry [1]" };
      }
      if (/which year|what year|speaking about/i.test(blob) && /2030|five years/i.test(blob)) {
        return { ok: true as const, text: "The years in view are the next five years through 2030 [1]" };
      }
      const line = messages.at(-1)?.content.match(/\[1\] ([^\n]+)/)?.[1];
      return line ? { ok: true as const, text: `${line} [1]` } : { ok: false as const };
    };
    await run(
      db,
      clock,
      "what do you think about the future of the tech industry?",
      search("AI will reshape the tech industry over the next five years through 2030."),
      smart,
      "flow2",
    );
    clock.advance(60_000);
    const year = await run(db, clock, "what year does the previous convo is speaking about?", search("2023 report"), smart, "flow2");
    expect(searchCalls(year)).toBe(0);
    expect(doneText(year)).toMatch(/2030|five years/i);
    expect(doneText(year)).toContain("future of the tech industry");

    clock.advance(60_000);
    const topic = await run(db, clock, "about which topic?", search("unrelated"), smart, "flow2");
    expect(searchCalls(topic)).toBe(0);
    expect(doneText(topic).toLowerCase()).toMatch(/tech industry|future/);
    expect(doneText(topic).toLowerCase()).not.toContain("do not specify");
    expect(doneText(topic)).toContain("Continuing from “what do you think about the future of the tech industry?”");

    clock.advance(60_000);
    const refers = await run(db, clock, "about what the year 2023 refers?", search("unrelated"), smart, "flow2");
    expect(searchCalls(refers)).toBe(0);
    // Still anchored on the root, even though 2023 was never in the root answer.
    expect(doneText(refers)).toContain("Continuing from “what do you think about the future of the tech industry?”");
  });
});

describe("recall without searching", () => {
  async function seeded() {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    await run(db, clock, "CM of Tamil Nadu", search("Joseph Vijay is the Chief Minister of Tamil Nadu."), speaker());
    clock.advance(600_000);
    await run(db, clock, "AQI of Delhi", search("Delhi AQI is 312, which is Very Poor."), speaker());
    clock.advance(600_000);
    return { db, clock };
  }

  it("finds a vaguely worded memory question and shows the answer given then", async () => {
    const { db, clock } = await seeded();
    const probe = search("unused");
    const events = await run(db, clock, "Which state CM did I ask about earlier", probe, speaker());
    expect(probe.calls).toBe(0);
    expect(intentOf(events)).toBe("recall");
    const text = doneText(events);
    expect(text).toContain("CM of Tamil Nadu");
    expect(text).toContain("Joseph Vijay");
    expect(text).toContain("from memory, not re-checked");
    expect(text).not.toContain("AQI");
    expect(events.some((event) => event.event === "recheck_action")).toBe(true);
    expect(workLog(events).memory).toMatchObject({ outcome: "recall", saved: 0 });
  });

  it("lists what was asked today, and does not list the memory questions themselves", async () => {
    const { db, clock } = await seeded();
    await run(db, clock, "What did I ask about Tamil Nadu?", search("unused"), speaker());
    const probe = search("unused");
    const events = await run(db, clock, "What all did I ask today?", probe, speaker());
    expect(probe.calls).toBe(0);
    const text = doneText(events);
    expect(text).toContain("CM of Tamil Nadu");
    expect(text).toContain("AQI of Delhi");
    expect(text).not.toContain("What did I ask about Tamil Nadu");
  });

  it("says what it has saved when asked what it remembers", async () => {
    const { db, clock } = await seeded();
    const events = await run(db, clock, "What do you remember about me?", search("unused"), speaker());
    const text = doneText(events);
    expect(text).toContain("2 questions");
    expect(text).toContain("2 answered");
    expect(memoryStats(db).facts).toBe(2);
    expect(text).toContain("2 facts");
  });

  it("offers a fresh lookup for a subject it never saw, with the subject as the search", async () => {
    const { db, clock } = await seeded();
    const events = await run(db, clock, "What did I ask about Mars?", search("unused"), speaker());
    const miss = events.find((event) => event.event === "no_record");
    expect(miss && miss.event === "no_record" && miss.search).toBe("mars");
    expect(doneText(events)).toContain("Your most recent questions");
  });

  it("checks the last answer again when the user only says 'is that still correct?'", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    await run(db, clock, "AQI of Delhi", search("Delhi AQI is 312, which is Very Poor."), speaker(), "t1");
    clock.advance(3_600_000);
    clock.advance(60_000);
    await run(db, clock, "and in Mumbai?", search("Mumbai AQI is 150, which is Poor."), speaker(), "t1");
    clock.advance(3_600_000);
    const probe = search("Mumbai AQI is 120, which is Moderate.");
    const events = await run(db, clock, "Is that still correct?", probe, speaker(), "t1");
    expect(probe.calls).toBeGreaterThanOrEqual(1);
    expect(probe.queries[0]).toBe("aqi of mumbai");
    expect(doneText(events)).toContain("You asked this before");
    expect(doneText(events)).toContain("differs");
  });

  it("remembers what the user says to remember and recalls it", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    const stored = await run(db, clock, "Remember that my team has 20 people", search("unused"), speaker());
    expect(doneText(stored)).toContain("Noted");
    clock.advance(60_000);
    const probe = search("unused");
    const events = await run(db, clock, "What did I tell you about my team?", probe, speaker());
    expect(probe.calls).toBe(0);
    expect(doneText(events)).toContain("You told me");
    expect(doneText(events)).toContain("20 people");
  });

  it("continues the previous question for a follow-up", async () => {
    const db = openLedger(":memory:");
    databases.push(db);
    const clock = mutableClock(START);
    await run(db, clock, "Weather in Chennai", search("Chennai weather is 31 degrees."), speaker(), "t2");
    clock.advance(60_000);
    const probe = search("Mumbai weather is 33 degrees.");
    await run(db, clock, "and in Mumbai?", probe, speaker(), "t2");
    expect(probe.queries[0]).toBe("weather in mumbai");
    // a different place is a different subject: Chennai's facts stay current
    expect(count(db, "claims WHERE superseded_by IS NULL")).toBe(2);
  });
});

function search(snippet: string): SearchClient & { calls: number; queries: string[] } {
  const state = {
    calls: 0,
    queries: [] as string[],
    async search(query: { query: string }): Promise<SearchResult> {
      state.calls += 1;
      state.queries.push(query.query);
      return {
        ok: true,
        cached: false,
        creditsUsed: 1,
        hits: [{ url: "https://www.thehindu.com/a", title: "thehindu.com", snippet, domain: "thehindu.com" }],
      };
    },
  };
  return state;
}

/** Quotes the first source sentence and cites it. A stand-in for the speaker model. */
function speaker() {
  return async (role: "router" | "reader" | "speaker", messages: Array<{ content: string }> = []) => {
    if (role !== "speaker") return { ok: false as const };
    const line = messages.at(-1)?.content.match(/\[1\] ([^\n]+)/)?.[1];
    return line ? { ok: true as const, text: `${line} [1]` } : { ok: false as const };
  };
}

function failingFetch(): FetchDeps {
  return {
    lookupHost: async () => ["1.1.1.1"],
    fetchImpl: async () => new Response("no", { status: 403, headers: { "content-type": "text/html" } }),
  };
}

function mutableClock(iso: string): Clock & { advance: (ms: number) => void } {
  let time = Date.parse(iso);
  return {
    now: () => new Date(time),
    advance(ms) {
      time += ms;
    },
  };
}

async function run(
  db: ReturnType<typeof openLedger>,
  clock: Clock,
  message: string,
  client: SearchClient,
  complete: (role: "router" | "reader" | "speaker", messages: Array<{ content: string }>) => Promise<{ ok: true; text: string } | { ok: false }>,
  threadId = "memory",
) {
  const events: CortexEvent[] = [];
  for await (const event of handleTurn(
    { message, threadId, timeZone: ZONE },
    { db, clock, search: client, fetchDeps: failingFetch(), complete: complete as never },
  )) events.push(event);
  return events;
}

function doneText(events: CortexEvent[]): string {
  const done = events.find((event) => event.event === "done");
  return done && done.event === "done" ? done.text : "";
}

function intentOf(events: CortexEvent[]): string {
  const intent = events.find((event) => event.event === "intent");
  return intent && intent.event === "intent" ? intent.intent : "";
}

function searchCalls(events: CortexEvent[]): number {
  const log = events.find((event) => event.event === "work_log");
  return log && log.event === "work_log" ? log.queries.length : -1;
}

function workLog(events: CortexEvent[]) {
  const log = events.find((event) => event.event === "work_log");
  if (!log || log.event !== "work_log") throw new Error("no work_log");
  return log;
}

function count(db: ReturnType<typeof openLedger>, from: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${from}`).get() as { n: number }).n;
}
