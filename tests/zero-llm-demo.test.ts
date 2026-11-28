import { describe, expect, it } from "vitest";
import { runZeroLlmDemo } from "../evals/lib/demo";
import { SAMPLE_PROMPTS } from "../src/shared/samples";

describe("zero-model demo", () => {
  it("runs all three brief prompts with no successful model call", async () => {
    const report = await runZeroLlmDemo();
    expect(report.ok).toBe(true);
    expect(report.failures).toEqual([]);
    expect(report.llmSuccesses).toBe(0);
    expect(report.cardBeforeLlm).toBe(true);
    expect(report.turns.map((turn) => turn.prompt)).toEqual([...SAMPLE_PROMPTS]);
    for (const turn of report.turns) {
      expect(turn.answer.length).toBeGreaterThan(0);
      expect(turn.log).not.toBeNull();
    }
    expect(report.turns.some((turn) => turn.cards.length > 0)).toBe(true);
  });
});
