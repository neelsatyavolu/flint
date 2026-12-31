import { describe, expect, it } from "vitest";
import { buildEntries, buildSections, groupByDate, groupName, parseGroup, pickNeedsYou, rangeIds, stepKey, threadIdOf, threadKey } from "./grouping";
import { bundle, item } from "./testFixtures";

const NOW = Date.UTC(2026, 9, 25, 15);

describe("grouping", () => {
  it("places a bundle where its latest mail falls", () => {
    const items = [item(1), item(2), item(3)];
    const b = bundle("newsletters", items[1]!.lastDate - 1);
    const keys = buildEntries(items, [b]).map((e) => e.key);
    expect(keys).toEqual(["t1", "t2", "b:newsletters", "t3"]);
  });

  it("appends a bundle older than everything", () => {
    const keys = buildEntries([item(1)], [bundle("notifications", 0)]).map((e) => e.key);
    expect(keys).toEqual(["t1", "b:notifications"]);
  });

  it("orders bundles for oldest-first lists", () => {
    const items = [item(3), item(2), item(1)];
    const keys = buildEntries(items, [bundle("notifications", items[1]!.lastDate + 1)], "oldest").map((e) => e.key);
    expect(keys).toEqual(["t3", "t2", "b:notifications", "t1"]);
  });

  it("keeps a date heading's key when mail above it leaves", () => {
    const old = item(3, { lastDate: NOW - 3 * 86_400_000 });
    const labels = (items: ReturnType<typeof item>[]) => groupByDate(buildEntries(items, []), NOW).filter((r) => r.kind === "label").map((r) => r.key);
    expect(labels([item(2), old])).toEqual(labels([item(1), item(2), old]));
  });

  it("inserts a label before each date group", () => {
    const rows = groupByDate(buildEntries([item(1), item(2, { lastDate: NOW - 3 * 86_400_000 })], []), NOW);
    expect(rows.map((r) => r.kind)).toEqual(["label", "thread", "label", "thread"]);
  });

  it("groups a project by category in its order, then subcategory, with unsorted mail first", () => {
    const g = (category: string, subcategory: string | null = null) => ({ group: { category, subcategory } });
    const items = [item(1, g("Other")), item(2, g("Dining", "Tokyo")), item(3), item(4, g("Dining")), item(5, g("Dining", "Kyoto")), item(6, g("Activities")), item(7, g("Dining", "Tokyo"))];
    const rows = groupByDate(buildSections(items, ["Activities", "Dining", "Other"]), NOW);
    expect(rows.map((r) => (r.kind === "label" ? [r.label, r.sub].filter(Boolean).join("/") : r.key))).toEqual([
      "Not sorted yet", "t3", "Activities", "t6", "Dining/Kyoto", "t5", "Dining/Tokyo", "t2", "t7", "Dining", "t4", "Other", "t1",
    ]);
  });

  it("heads each category with what it takes, but not mail still to be sorted", () => {
    const rows = groupByDate(buildSections([item(1, { group: { category: "Dining", subcategory: "Kyoto" } }), item(2)], ["Dining"]), NOW);
    expect(rows.flatMap((r) => (r.kind === "label" ? [[r.key, r.group]] : []))).toEqual([["l:Not sorted yet", undefined], ["l:Dining/Kyoto", { category: "Dining", subcategory: "Kyoto" }]]);
  });

  it("reads a category as typed", () => {
    expect(parseGroup(" Dining /  Kyoto ")).toEqual({ category: "Dining", subcategory: "Kyoto" });
    expect(parseGroup("Hotels /")).toEqual({ category: "Hotels", subcategory: null });
    expect(parseGroup(" / Kyoto")).toBeNull();
    expect(groupName({ category: "Dining", subcategory: "Kyoto" })).toBe("Dining / Kyoto");
  });

  it("lifts mail that needs you above everything, newest first", () => {
    const items = [item(1), item(2), item(3)];
    const rows = groupByDate(buildEntries(items, [bundle("newsletters", items[0]!.lastDate + 1)], "newest", [3, 2]), NOW);
    expect(rows[0]).toMatchObject({ kind: "label", label: "Needs you" });
    expect(rows.filter((r) => r.kind !== "label").map((r) => r.key)).toEqual(["t2", "t3", "b:newsletters", "t1"]);
    expect(buildEntries(items, [], "oldest", [3]).map((e) => e.key)).toEqual(["t1", "t2", "t3"]);
  });

  it("caps Needs you, and leaves out old mail and rows far down the list", () => {
    const many = Array.from({ length: 60 }, (_, i) => item(i + 1, { lastDate: NOW - i * 60_000 }));
    expect([...pickNeedsYou(many, many.map((i) => i.id))]).toEqual([1, 2, 3, 4, 5]);
    expect(pickNeedsYou(many, [50]).size).toBe(0);
    expect(pickNeedsYou([item(1, { lastDate: NOW }), item(2, { lastDate: NOW - 15 * 86_400_000 })], [2]).size).toBe(0);
  });

  it("maps keys to ids", () => {
    expect(threadIdOf(threadKey(7))).toBe(7);
    expect(threadIdOf("b:newsletters")).toBeNull();
    expect(threadIdOf(null)).toBeNull();
  });

  it("selects an inclusive range and skips bundles", () => {
    const entries = buildEntries([item(1), item(2), item(3), item(4)], [bundle("newsletters", item(2).lastDate - 1)]);
    expect(rangeIds(entries, "t1", "t3")).toEqual([1, 2, 3]);
    expect(rangeIds(entries, "t3", "t1")).toEqual([1, 2, 3]);
    expect(rangeIds(entries, null, "t2")).toEqual([2]);
    expect(rangeIds(entries, "t1", "t99")).toEqual([]);
  });

  it("steps through rows and clamps at the ends", () => {
    const entries = buildEntries([item(1), item(2)], [bundle("newsletters", 0)]);
    expect(stepKey(entries, null, 1)).toBe("t1");
    expect(stepKey(entries, null, -1)).toBe("b:newsletters");
    expect(stepKey(entries, "t1", 1)).toBe("t2");
    expect(stepKey(entries, "t2", 1)).toBe("b:newsletters");
    expect(stepKey(entries, "b:newsletters", 1)).toBe("b:newsletters");
    expect(stepKey(entries, "t1", -1)).toBe("t1");
    expect(stepKey(entries, "t2", 1, false)).toBe("t2");
    expect(stepKey([], null, 1)).toBeNull();
  });
});
