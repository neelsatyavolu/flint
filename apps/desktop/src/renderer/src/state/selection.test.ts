import { describe, expect, it } from "vitest";
import type { ThreadListItem } from "@flint/core";
import { rangeIds, threadKey, type ListEntry } from "./grouping";
import { createNavStore } from "./nav";

const entries: ListEntry[] = [1, 2, 3, 4, 5, 6].map((id) => ({ kind: "thread", key: threadKey(id), item: { id } as ThreadListItem }));
const between = (from: string | null, to: string) => rangeIds(entries, from, to);

describe("Shift selection", () => {
  it("measures every Shift-click from the same start, so it can shrink and turn around", () => {
    const nav = createNavStore();
    nav.getState().openThread(3);
    nav.getState().extendTo("t6", between);
    expect(nav.getState().selected).toEqual([3, 4, 5, 6]);
    nav.getState().extendTo("t4", between);
    expect(nav.getState().selected).toEqual([3, 4]);
    nav.getState().extendTo("t1", between);
    expect(nav.getState().selected).toEqual([1, 2, 3]);
  });

  it("starts from the last checked row and keeps rows picked one by one", () => {
    const nav = createNavStore();
    nav.getState().check(1);
    nav.getState().check(4);
    nav.getState().extendTo("t6", between);
    expect(nav.getState().selected).toEqual([1, 4, 5, 6]);
    nav.getState().extendTo("t5", between);
    expect(nav.getState().selected).toEqual([1, 4, 5]);
  });

  it("begins at the clicked row when nothing was picked before", () => {
    const nav = createNavStore();
    nav.getState().extendTo("t2", between);
    expect(nav.getState().selected).toEqual([2]);
  });
});
