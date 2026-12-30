import { describe, expect, it } from "vitest";
import { isQuoteOf, smallSummary } from "./small";

describe("the on-device summary", () => {
  const newest = "Perfect. One more thing: please include the reminder fallback, since people ask about it.";
  const plan = smallSummary(undefined, newest);

  it("lists what is left to do when the newest message asks for it", () => {
    const text = plan.toText({ summary: "Daniel is happy.", ask: "please include the reminder fallback", actions: ["include the fallback", "none"] });
    expect(text).toBe("Daniel is happy.\n\nAction needed:\n- Include the fallback");
  });

  it("drops actions the newest message does not ask for", () => {
    for (const ask of ["nothing", "", "do we back off on every 429?"]) {
      expect(plan.toText({ summary: "Merged.", ask, actions: ["confirm the behavior"] })).toBe("Merged.");
    }
  });

  it("recognizes a quote with small slips, and Japanese", () => {
    expect(isQuoteOf("Please include reminder fallback!", newest)).toBe(true);
    expect(isQuoteOf("金曜日の15時はいかがでしょうか", "田中です。金曜日の15時はいかがでしょうか。")).toBe(true);
    expect(isQuoteOf("金曜日はいかがでしょうか", "では金曜日にお待ちしております。")).toBe(false);
  });
});
