import { describe, expect, it } from "vitest";
import { loadFixture } from "../../fixtures";
import type { Rule, RuleAction, RuleCondition } from "../types";
import { evaluateRules, isUnsafeRegex, matchCondition, matchRule, normalizeBlockPattern, resolveCategory, senderMatchesBlocked, type RuleMessage } from "./index";

type Input =
  | { fn: "matchCondition"; condition: RuleCondition; message: RuleMessage }
  | { fn: "matchRule"; rule: Rule; message: RuleMessage }
  | { fn: "evaluateRules"; rules: Rule[]; message: RuleMessage }
  | { fn: "resolveCategory"; actions: RuleAction[]; fallback: "people" }
  | { fn: "senderMatchesBlocked"; sender: string; blocked: string[] }
  | { fn: "normalizeBlockPattern"; value: string };
const fixture = loadFixture<Input, unknown>("rules");

describe("rules fixtures", () => {
  it.each(fixture.cases)("$name", ({ input, expect: want }) => {
    switch (input.fn) {
      case "matchCondition": return expect(matchCondition(input.condition, input.message)).toBe(want);
      case "matchRule": return expect(matchRule(input.rule, input.message)).toBe(want);
      case "evaluateRules": return expect(evaluateRules(input.rules, input.message)).toEqual(want);
      case "resolveCategory": return expect(resolveCategory(input.actions, input.fallback)).toBe(want);
      case "senderMatchesBlocked": return expect(senderMatchesBlocked(input.sender, new Set(input.blocked))).toBe(want);
      case "normalizeBlockPattern": return expect(normalizeBlockPattern(input.value)).toBe(want);
    }
  });
});

describe("ReDoS guard", () => {
  const sampleMessage: RuleMessage = {
    accountId: "a1",
    from: [{ name: "Alice", address: "alice@example.com" }],
    to: [{ name: "Me", address: "me@example.com" }],
    cc: [],
    subject: `${"a".repeat(40)}!`,
    body: "",
    headers: {},
    hasAttachments: false,
  };

  it.each(["(a+)+$", "(a*)*$", "([a-z]+)+$", "((a+))+$", "(a{1,5})+$", "(a|aa)+$"])("rejects nested-quantifier ReDoS pattern %s", (pattern) => {
    expect(isUnsafeRegex(pattern)).toBe(true);
    const started = Date.now();
    expect(matchCondition({ field: "subject", op: "matches", value: pattern }, sampleMessage)).toBe(false);
    expect(Date.now() - started).toBeLessThan(50);
  });

  it.each(["^your .* acme$", "(invoice|receipt)\\s+#?\\d+", "^[a-z0-9._-]+$", "^(\\d{4}-){2}\\d{4}$"])("allows safe pattern %s", (pattern) => {
    expect(isUnsafeRegex(pattern)).toBe(false);
  });
});
