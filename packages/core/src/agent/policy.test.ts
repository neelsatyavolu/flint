import { describe, expect, it } from "vitest";
import { sendRule } from "./policy";
import { settings } from "./test-helpers";

const rule = (agents: Parameters<typeof settings>[0], name: string) => sendRule(settings(agents).agents, name);

describe("sendRule", () => {
  it("lets exempt agents skip 'ask', matching the exact name", () => {
    expect(rule({ send: "ask", sendWithoutAsking: ["Cabo Bot"] }, "Cabo Bot")).toBe("allow");
    expect(rule({ send: "ask", sendWithoutAsking: ["Cabo Bot"] }, "cabo bot")).toBe("ask");
    expect(rule({ send: "ask", sendWithoutAsking: ["Cabo Bot"] }, "codex")).toBe("ask");
  });

  it("never lifts 'deny'", () => {
    expect(rule({ send: "deny", sendWithoutAsking: ["Cabo Bot"] }, "Cabo Bot")).toBe("deny");
  });

  it("ignores the names unnamed agents get", () => {
    for (const name of ["cli", "agent"]) expect(rule({ send: "ask", sendWithoutAsking: [name] }, name)).toBe("ask");
  });
});
