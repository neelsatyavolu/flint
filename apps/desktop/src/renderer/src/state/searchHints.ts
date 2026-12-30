import { readStored, writeStored } from "../lib/storage";

/** `kind` tells a search made before and a person apart from an operator. A recent search replaces the whole text. */
export type SearchHint = { token: string; description: string; kind?: "recent" | "person" };

const OPERATORS: SearchHint[] = [
  { token: "from:", description: "Sender" },
  { token: "to:", description: "Recipient" },
  { token: "cc:", description: "Copied to" },
  { token: "subject:", description: "Words in the subject" },
  { token: "has:attachment", description: "With attachments" },
  { token: "filename:", description: "An attachment's name, like invoice or .pdf" },
  { token: "is:unread", description: "Unread only" },
  { token: "is:pinned", description: "Pinned only" },
  { token: "is:read", description: "Read only" },
  { token: "is:snoozed", description: "Snoozed" },
  { token: "is:muted", description: "Muted" },
  { token: "in:", description: "Inbox, sent, drafts, archive, trash" },
  { token: "newer_than:", description: "In the last 7d, 2w, 3m or 1y" },
  { token: "older_than:", description: "Older than 7d, 2w, 3m or 1y" },
  { token: "larger:", description: "Bigger than a size, like 5m" },
  { token: "before:", description: "Before a date, YYYY-MM-DD" },
  { token: "after:", description: "After a date, YYYY-MM-DD" },
  { token: "account:", description: "One account" },
];

/** Operator suggestions for the word being typed. Empty input shows them all. */
export function searchHints(input: string): SearchHint[] {
  const last = input.split(/\s+/).pop() ?? "";
  if (last === "") return OPERATORS;
  const word = last.toLowerCase();
  if (word.includes(":") && OPERATORS.some((o) => o.token === word)) return [];
  return OPERATORS.filter((o) => o.token.startsWith(word) && o.token !== word);
}

const PERSON = /^-?(from|to|cc):(\S+)$/i;

/** The start of a name or address being typed after from:, to: or cc:, or null. */
export function personPrefix(input: string): string | null {
  return PERSON.exec(input.split(/\s+/).pop() ?? "")?.[2] ?? null;
}

/** People to finish the from:, to: or cc: being typed. One already typed in full is left out. */
export function personHints(input: string, people: { name: string; address: string }[]): SearchHint[] {
  const word = input.split(/\s+/).pop() ?? "";
  const m = PERSON.exec(word);
  if (!m) return [];
  const head = word.slice(0, word.length - m[2]!.length);
  return people.filter((p) => p.address.toLowerCase() !== m[2]!.toLowerCase()).map((p) => ({ token: `${head}${p.address}`, description: p.name || p.address, kind: "person" }));
}

const RECENT_KEY = "flint.searches";
const MAX_RECENT = 4;

export function recentSearches(): string[] {
  try {
    const list: unknown = JSON.parse(readStored(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === "string").slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}
export function rememberSearch(text: string): void {
  const search = text.trim();
  if (search.length < 2) return;
  writeStored(RECENT_KEY, JSON.stringify([search, ...recentSearches().filter((s) => s.toLowerCase() !== search.toLowerCase())].slice(0, MAX_RECENT)));
}
export const recentHints = (): SearchHint[] => recentSearches().map((token) => ({ token, description: "Recent", kind: "recent" }));

/** Replaces the word being typed with the chosen operator or person, or everything with a recent search. */
export function applyHint(input: string, hint: SearchHint): string {
  if (hint.kind === "recent") return hint.token;
  const head = input.replace(/\S*$/, "");
  // A finished term gets a space, so the next one can be typed straight away.
  return `${head}${hint.token}${hint.kind === "person" || !hint.token.endsWith(":") ? " " : ""}`;
}
