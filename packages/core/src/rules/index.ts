import type { Address, Category, Rule, RuleAction, RuleCondition } from "../types";

/** What a rule can look at. `body` is plain text. Header names are lowercase. */
export type RuleMessage = {
  accountId: string;
  from: Address[];
  to: Address[];
  cc: Address[];
  bcc?: Address[];
  subject: string;
  body: string;
  headers: Record<string, string>;
  hasAttachments: boolean;
};

const MAX_PATTERN = 200;
const MAX_HAYSTACK = 200_000;
const MAX_REGEX_CACHE = 256;

const regexCache = new Map<string, RegExp | null>();

const label = (a: Address) => `${a.name} <${a.address}>`.toLowerCase();

function haystacks(field: RuleCondition["field"], m: RuleMessage): string[] {
  switch (field) {
    case "from": return m.from.map(label);
    case "to": return m.to.map(label);
    case "cc": return m.cc.map(label);
    case "any_recipient": return [...m.to, ...m.cc, ...(m.bcc ?? [])].map(label);
    case "subject": return [m.subject.toLowerCase()];
    case "body": return [m.body.slice(0, MAX_HAYSTACK).toLowerCase()];
    case "list_id": return [(m.headers["list-id"] ?? "").toLowerCase()];
    case "has_attachment": return [];
  }
}

const isAddressField = (f: RuleCondition["field"]) => f === "from" || f === "to" || f === "cc" || f === "any_recipient";

function addressesFor(field: RuleCondition["field"], m: RuleMessage): Address[] {
  if (field === "from") return m.from;
  if (field === "to") return m.to;
  if (field === "cc") return m.cc;
  return [...m.to, ...m.cc, ...(m.bcc ?? [])];
}

export function matchCondition(c: RuleCondition, m: RuleMessage): boolean {
  if (c.field === "has_attachment") return c.op === "is_true" ? m.hasAttachments : false;
  const value = c.value.toLowerCase();
  if (!value && c.op !== "matches") return false;

  if (c.op === "equals" && isAddressField(c.field)) {
    return addressesFor(c.field, m).some((a) => a.address.toLowerCase() === value || a.name.toLowerCase() === value);
  }
  if (c.op === "ends_with" && isAddressField(c.field)) {
    return addressesFor(c.field, m).some((a) => a.address.toLowerCase().endsWith(value));
  }
  const hay = haystacks(c.field, m);
  switch (c.op) {
    case "contains": return hay.some((h) => h.includes(value));
    case "equals": return hay.some((h) => h === value);
    case "ends_with": return hay.some((h) => h.endsWith(value));
    case "matches": return hay.some((h) => safeRegex(c.value, h));
    case "is_true": return false;
  }
}

/**
 * Detects catastrophic backtracking shapes (nested quantifiers like `(a+)+`, `(a*)*`, `([a-z]+)+`, `((a+))+`,
 * `(a{1,5})+`, quantified overlapping alternations like `(a|a)+` / `(a|aa)+`, or quantified backreferences).
 */
export function isUnsafeRegex(pattern: string): boolean {
  type GroupFrame = { hasQuantifier: boolean; branches: string[]; branchStart: number; bodyStart: number };
  const stack: GroupFrame[] = [];
  let inClass = false;
  let lastClosed: GroupFrame | null = null;
  let lastWasBackref = false;

  const isRepeatingBrace = (idx: number): { end: number; variable: boolean; unbounded: boolean } | null => {
    const close = pattern.indexOf("}", idx + 1);
    if (close < 0) return null;
    const body = pattern.slice(idx + 1, close);
    const m = /^(\d+)(?:,(\d*))?$/.exec(body);
    if (!m) return null;
    const min = Number(m[1]);
    const hasComma = body.includes(",");
    const max = hasComma ? (m[2] === "" ? Infinity : Number(m[2])) : min;
    // Fixed-width small repetitions like \d{4} or (\d{4}-){2} have no exponential backtracking.
    const variable = hasComma && min !== max;
    const unbounded = max === Infinity || max > 20;
    return { end: close, variable, unbounded };
  };

  const branchesOverlap = (branches: string[]): boolean => {
    if (branches.length < 2) return false;
    const cleaned = branches.map((b) => b.trim());
    for (let i = 0; i < cleaned.length; i++) {
      const a = cleaned[i]!;
      if (a === "" || /(?:^|[^\\])(?:\.|\\[wdsWDS])/.test(a)) return true;
      for (let j = i + 1; j < cleaned.length; j++) {
        const b = cleaned[j]!;
        if (a === b || a.startsWith(b) || b.startsWith(a)) return true;
      }
    }
    return false;
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const next = pattern[i + 1];
      lastWasBackref = !inClass && next !== undefined && next >= "1" && next <= "9";
      lastClosed = null;
      i += 1;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      lastClosed = null;
      lastWasBackref = false;
      continue;
    }
    if (ch === "(") {
      let bodyStart = i + 1;
      if (pattern[bodyStart] === "?") {
        if (pattern[bodyStart + 1] === ":" || pattern[bodyStart + 1] === "=" || pattern[bodyStart + 1] === "!") {
          bodyStart += 2;
        } else if (pattern[bodyStart + 1] === "<") {
          const endName = pattern.indexOf(">", bodyStart + 2);
          if (endName > bodyStart) bodyStart = endName + 1;
        }
      }
      stack.push({ hasQuantifier: false, branches: [], branchStart: bodyStart, bodyStart });
      lastClosed = null;
      lastWasBackref = false;
      continue;
    }
    if (ch === "|") {
      const top = stack.at(-1);
      if (top) {
        top.branches.push(pattern.slice(top.branchStart, i));
        top.branchStart = i + 1;
      }
      lastClosed = null;
      lastWasBackref = false;
      continue;
    }
    if (ch === ")") {
      const popped = stack.pop() ?? null;
      if (popped) {
        popped.branches.push(pattern.slice(popped.branchStart, i));
        const parent = stack.at(-1);
        if (parent && popped.hasQuantifier) parent.hasQuantifier = true;
      }
      lastClosed = popped;
      lastWasBackref = false;
      continue;
    }
    if (ch === "*" || ch === "+" || ch === "{") {
      let variable = true;
      let unbounded = true;
      if (ch === "{") {
        const brace = isRepeatingBrace(i);
        if (!brace) {
          lastClosed = null;
          lastWasBackref = false;
          continue;
        }
        i = brace.end;
        variable = brace.variable;
        unbounded = brace.unbounded;
      }
      if (unbounded || variable) {
        if (lastWasBackref) return true;
        if (unbounded && lastClosed && (lastClosed.hasQuantifier || branchesOverlap(lastClosed.branches))) return true;
        const top = stack.at(-1);
        if (top) top.hasQuantifier = true;
      }
      // Consume optional lazy/possessive modifier without treating it as another atom.
      if (pattern[i + 1] === "?") i += 1;
      lastClosed = null;
      lastWasBackref = false;
      continue;
    }
    lastClosed = null;
    lastWasBackref = false;
  }
  return false;
}

function compileRuleRegex(pattern: string): RegExp | null {
  if (!pattern || pattern.length > MAX_PATTERN) return null;
  if (regexCache.has(pattern)) {
    const cached = regexCache.get(pattern)!;
    regexCache.delete(pattern);
    regexCache.set(pattern, cached);
    return cached;
  }
  let compiled: RegExp | null = null;
  if (!isUnsafeRegex(pattern)) {
    try {
      compiled = new RegExp(pattern, "i");
    } catch {
      compiled = null;
    }
  }
  if (regexCache.size >= MAX_REGEX_CACHE) {
    const oldest = regexCache.keys().next().value;
    if (oldest !== undefined) regexCache.delete(oldest);
  }
  regexCache.set(pattern, compiled);
  return compiled;
}

function safeRegex(pattern: string, text: string): boolean {
  const re = compileRuleRegex(pattern);
  return re ? re.test(text) : false;
}

/** A rule with no conditions never matches. */
export function matchRule(rule: Rule, m: RuleMessage): boolean {
  if (!rule.enabled || rule.conditions.length === 0) return false;
  if (rule.accountId !== null && rule.accountId !== m.accountId) return false;
  return rule.match === "all"
    ? rule.conditions.every((c) => matchCondition(c, m))
    : rule.conditions.some((c) => matchCondition(c, m));
}

/** Actions of every matching rule, in rule order (sortOrder, then id). Later category actions win via resolveCategory. */
export function evaluateRules(rules: readonly Rule[], m: RuleMessage): RuleAction[] {
  return [...rules]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
    .filter((r) => matchRule(r, m))
    .flatMap((r) => r.actions);
}

export function resolveCategory(actions: readonly RuleAction[], fallback: Category): Category {
  let out = fallback;
  for (const a of actions) if (a.type === "category") out = a.category;
  return out;
}

/** True when a lowercase address matches a blocked pattern: exact address or '@domain'. */
export function senderMatchesBlocked(address: string, patterns: ReadonlySet<string>): boolean {
  const a = address.trim().toLowerCase();
  if (!a || patterns.size === 0) return false;
  if (patterns.has(a)) return true;
  const at = a.lastIndexOf("@");
  return at >= 0 && patterns.has(a.slice(at));
}

/** Normalizes user input into a stored pattern: lowercase address, or '@domain' for a bare domain. */
export function normalizeBlockPattern(input: string): string | null {
  const v = input.trim().toLowerCase().replace(/^<|>$/g, "");
  if (!v) return null;
  if (v.startsWith("@")) return /^@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
  if (v.includes("@")) return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
  return /^[^@\s]+\.[^@\s]+$/.test(v) ? `@${v}` : null;
}
