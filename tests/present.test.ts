import { describe, expect, it } from "vitest";
import { publish } from "../src/core/orchestrator/rows";
import { fixtureReply } from "../src/web/lib/fixture";
import { presentReply, presentRow } from "../src/web/lib/present";

describe("card measures", () => {
  it("clamps age to the shelf and leaves verdictAt null until a probe", () => {
    const row = publish({
      id: "c1",
      entity: "Pro",
      attribute: "price",
      value: "$25",
      quote: null,
      sourceUrl: null,
      zone: "green",
      asOf: null,
      verdict: null,
      seeded: false,
      kind: "figure",
      residualRisk: false,
      ageS: 1_000,
      trustS: 600,
      shelfS: 800,
    });
    expect(row.age).toBe(1);
    expect(row.verdictAt).toBeNull();
    expect(row.priorValue).toBeNull();
  });
});

describe("entry view", () => {
  it("renders a mocked ledger turn without deciding zones itself", () => {
    const view = presentReply(fixtureReply(), "2026-11-28T03:50:00.000Z", "Asia/Kolkata");
    expect(view.shape).toBe("ledger");
    expect(view.lead).toContain("$25/month");
    expect(view.rows.map((row) => row.stamp?.text)).toEqual(["CHANGED", "CONFIRMED", "UNVERIFIED"]);
    expect(view.rows[0]?.struck).toBe(true);
    expect(view.rows[0]?.prior).toBe("$20/mo");
    expect(view.rows[2]?.dashed).toBe(true);
    expect(view.rows[1]?.shelf?.caption).toBe("Trusted 10 min · re-checked after 7 days");
    expect(view.footer).toContain("live");
    expect(view.sources[0]?.line).toContain("supabase.com");
    expect(view.work?.line).toContain("Searched 1");
    expect(view.mark?.label).toBe("stale");
  });

  it("keeps the ink ratio that the server already computed", () => {
    const view = presentRow({
      id: "c9",
      entity: "AQI",
      attribute: "Delhi",
      value: "312",
      quote: "Delhi AQI is 312.",
      sourceUrl: "https://aqi.in/delhi",
      zone: "green",
      asOf: "00:15",
      verdict: "served",
      seeded: false,
      kind: "figure",
      residualRisk: false,
      age: 0.25,
      ageS: 100,
      trustS: 0,
      shelfS: 400,
      verdictAt: null,
      party: "third",
    }, "Asia/Kolkata");
    expect(view.age).toBe(0.25);
    expect(view.stamp?.text).toBe("SERVED");
  });
});
