import type { Bundle, ThreadListItem } from "@flint/core";
import { createDateGrouper } from "../lib/format";

export type ThreadEntry = { kind: "thread"; key: string; item: ThreadListItem; needsYou?: true };
export type BundleEntry = { kind: "bundle"; key: string; bundle: Bundle };
export type ListEntry = ThreadEntry | BundleEntry;

export type LabelRow = { kind: "label"; key: string; label: string };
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

/** Inserts a label before the first entry of each group: "Needs you", then dates. */
export function groupByDate(entries: ListEntry[], now: number = Date.now()): DisplayRow[] {
  const rows: DisplayRow[] = [];
  const labelFor = createDateGrouper(now);
  let current = "";
  for (const entry of entries) {
    const label = entry.kind === "thread" && entry.needsYou ? "Needs you" : labelFor(entryDate(entry));
    if (label !== current) {
      current = label;
      rows.push({ kind: "label", key: `l:${label}:${rows.length}`, label });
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
