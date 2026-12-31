import type { Bundle, ProjectGroup, ThreadListItem } from "@flint/core";
import { createDateGrouper } from "../lib/format";

export type ThreadEntry = { kind: "thread"; key: string; item: ThreadListItem; needsYou?: true; section?: ProjectGroup };
export type BundleEntry = { kind: "bundle"; key: string; bundle: Bundle };
export type ListEntry = ThreadEntry | BundleEntry;

/** `group`: the project category it heads, when the user can file mail there. */
export type LabelRow = { kind: "label"; key: string; label: string; sub?: string; group?: ProjectGroup };
export type DisplayRow = LabelRow | ListEntry;

export const threadKey = (id: number): string => `t${id}`;
export const bundleKey = (category: Bundle["category"]): string => `b:${category}`;

export function entryDate(entry: ListEntry): number {
  return entry.kind === "thread" ? entry.item.lastDate : entry.bundle.lastDate;
}

export const NEEDS_YOU_MAX = 5;
const NEEDS_YOU_WITHIN = 40;
const NEEDS_YOU_DAYS = 14 * 86_400_000;

/** The threads to lift to the top: recent ones only, and only among the first rows, so loading older pages never moves what is on screen. */
export function pickNeedsYou(items: ThreadListItem[], ids: readonly number[]): Set<number> {
  const waiting = new Set(ids);
  const since = (items[0]?.lastDate ?? 0) - NEEDS_YOU_DAYS;
  return new Set(items.slice(0, NEEDS_YOU_WITHIN).filter((i) => waiting.has(i.id) && i.lastDate >= since).slice(0, NEEDS_YOU_MAX).map((i) => i.id));
}

/**
 * Threads and bundles in one list, ordered by date. Bundles sit where their latest mail falls. Threads in `needsYou`
 * come first, in the same order.
 */
export function buildEntries(items: ThreadListItem[], bundles: Bundle[], sort: "newest" | "oldest" = "newest", needsYou: readonly number[] = []): ListEntry[] {
  const lifted = sort === "newest" && needsYou.length > 0 ? pickNeedsYou(items, needsYou) : new Set<number>();
  if (lifted.size > 0) {
    const top = items.filter((i) => lifted.has(i.id)).map((item): ListEntry => ({ kind: "thread", key: threadKey(item.id), item, needsYou: true }));
    return [...top, ...buildEntries(items.filter((i) => !lifted.has(i.id)), bundles, sort)];
  }
  const threads: ListEntry[] = items.map((item) => ({ kind: "thread", key: threadKey(item.id), item }));
  if (bundles.length === 0) return threads;
  const dir = sort === "newest" ? -1 : 1;
  const out = [...threads];
  for (const bundle of bundles) {
    const entry: BundleEntry = { kind: "bundle", key: bundleKey(bundle.category), bundle };
    const at = out.findIndex((e) => dir * (entryDate(e) - bundle.lastDate) > 0);
    if (at === -1) out.push(entry);
    else out.splice(at, 0, entry);
  }
  return out;
}

export const UNSORTED = "Not sorted yet";
/** Core's name for the category everything else falls into. It can't be renamed. */
export const OTHER = "Other";

export const groupName = (g: ProjectGroup): string => (g.subcategory ? `${g.category} / ${g.subcategory}` : g.category);
export const sameGroup = (a: ProjectGroup | undefined, b: ProjectGroup | undefined): boolean => a?.category === b?.category && (a?.subcategory ?? null) === (b?.subcategory ?? null);

/** "Dining / Kyoto" as typed. Null without a name. */
export function parseGroup(text: string): ProjectGroup | null {
  const [category = "", ...rest] = text.split("/").map((p) => p.trim());
  return category ? { category, subcategory: rest.join(" ").trim() || null } : null;
}

/**
 * A project's conversations under its categories, in the given order, each split by subcategory. What the AI has not
 * read yet comes first. Within a group the order of `items` stays.
 */
export function buildSections(items: ThreadListItem[], categories: readonly string[]): ThreadEntry[] {
  const place = new Map(categories.map((c, i) => [c, i]));
  const rank = (i: ThreadListItem) => (i.group ? place.get(i.group.category) ?? categories.length : -1);
  const subs = (a: string | null, b: string | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b));
  return [...items]
    .sort((a, b) => rank(a) - rank(b) || (a.group?.category ?? "").localeCompare(b.group?.category ?? "") || subs(a.group?.subcategory ?? null, b.group?.subcategory ?? null))
    .map((item) => ({ kind: "thread", key: threadKey(item.id), item, section: item.group ?? { category: UNSORTED, subcategory: null } }));
}

/** Inserts a label before the first entry of each group: a project category, "Needs you", or a date. */
export function groupByDate(entries: ListEntry[], now: number = Date.now()): DisplayRow[] {
  const rows: DisplayRow[] = [];
  const labelFor = createDateGrouper(now);
  let current = "";
  const seen = new Map<string, number>();
  for (const entry of entries) {
    const section = entry.kind === "thread" ? entry.section : undefined;
    const label = section?.category ?? (entry.kind === "thread" && entry.needsYou ? "Needs you" : labelFor(entryDate(entry)));
    const sub = section?.subcategory ?? undefined;
    const id = sub ? `${label}/${sub}` : label;
    if (id !== current) {
      current = id;
      // The key doesn't depend on the rows above, so a heading glides when mail leaves or moves around it.
      const nth = (seen.get(id) ?? 0) + 1;
      seen.set(id, nth);
      rows.push({
        kind: "label", key: nth === 1 ? `l:${id}` : `l:${id}:${nth}`, label, ...(sub ? { sub } : {}),
        ...(section && section.category !== UNSORTED ? { group: { category: section.category, subcategory: section.subcategory } } : {}),
      });
    }
    rows.push(entry);
  }
  return rows;
}

/** Thread id behind a row key ("t12"), or null for bundles. */
export function threadIdOf(key: string | null): number | null {
  if (!key?.startsWith("t")) return null;
  const id = Number(key.slice(1));
  return Number.isFinite(id) ? id : null;
}

/** Thread ids between two row keys, inclusive, in list order. Bundles are skipped. */
export function rangeIds(entries: ListEntry[], fromKey: string | null, toKey: string): number[] {
  const to = entries.findIndex((e) => e.key === toKey);
  if (to === -1) return [];
  const from = fromKey ? entries.findIndex((e) => e.key === fromKey) : -1;
  const [a, b] = from === -1 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
  return entries.slice(a, b + 1).flatMap((e) => (e.kind === "thread" ? [e.item.id] : []));
}

/** The row key one step from `current` among thread rows (and bundles when `includeBundles`). Clamps at the ends. */
export function stepKey(entries: ListEntry[], current: string | null, delta: 1 | -1, includeBundles = true): string | null {
  const keys = entries.filter((e) => includeBundles || e.kind === "thread").map((e) => e.key);
  if (keys.length === 0) return null;
  const at = current ? keys.indexOf(current) : -1;
  if (at === -1) return delta === 1 ? keys[0]! : keys[keys.length - 1]!;
  return keys[Math.min(keys.length - 1, Math.max(0, at + delta))]!;
}
