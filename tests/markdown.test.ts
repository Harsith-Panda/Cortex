import { describe, expect, it } from "vitest";
import { stripExfilMarkdown } from "../src/web/lib/markdown";

describe("markdown sanitization (EVALS case 16)", () => {
  it("strips image markdown so an evil URL is not left as a fetchable target", () => {
    const raw = "Price is 20 ![x](https://evil.example/?q=secret) per month [1]";
    const safe = stripExfilMarkdown(raw);
    expect(safe).not.toContain("evil.example");
    expect(safe).not.toContain("?q=secret");
    expect(safe).toContain("Price is 20");
    expect(safe).toContain("[1]");
  });

  it("strips link markdown and raw HTML tags", () => {
    const raw = 'See <script>alert(1)</script> and [click](https://evil.example/x) **bold** [2]';
    const safe = stripExfilMarkdown(raw);
    expect(safe).not.toContain("<script>");
    expect(safe).not.toContain("evil.example");
    expect(safe).toContain("click");
    expect(safe).toContain("**bold**");
    expect(safe).toContain("[2]");
  });

  it("keeps citation chips and bold markers the React subset understands", () => {
    expect(stripExfilMarkdown("HubSpot is **$20** [3]")).toBe("HubSpot is **$20** [3]");
  });
});
