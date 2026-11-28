import { describe, expect, it } from "vitest";
import { fixedClock } from "../src/core/time/clock";
import { ledgerCaption } from "../src/web/lib/caption";

describe("ledger caption", () => {
  it("reads Monday from the time resolver in the caller's zone", () => {
    const caption = ledgerCaption(fixedClock("2026-11-27T18:11:00.000Z"), "Asia/Kolkata");
    expect(caption).toContain("Fri 27 Nov");
    expect(caption).toContain("23:41");
    expect(caption).toContain('"Monday" means Mon 23 Nov.');
  });
});
