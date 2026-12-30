import { describe, expect, it, vi } from "vitest";
import type { ThreadListItem } from "@flint/core";
import { runDeleteRequest } from "./deleteForever";
import type { ListStore } from "./listStore";
import { createNavStore } from "./nav";

function rig(api: object) {
  const nav = createNavStore();
  nav.getState().go({ view: "trash" });
  const items = [1, 2, 3].map((id) => ({ id })) as ThreadListItem[];
  const list = { raw: items, items, hide: vi.fn(), unhide: vi.fn(), refresh: vi.fn(async () => undefined) };
  const notify = vi.fn();
  return { nav, list, notify, deps: { api: api as never, list: { getState: () => list } as unknown as ListStore, nav, notify, getSettings: () => undefined } };
}

describe("runDeleteRequest", () => {
  it("opens the next conversation and hides the deleted one at once", async () => {
    const r = rig({ deleteForever: async () => ({ deleted: 1 }) });
    r.nav.getState().openThread(2);
    await runDeleteRequest(r.deps, { kind: "threads", ids: [2] });
    expect(r.nav.getState().openId).toBe(3);
    expect(r.list.hide).toHaveBeenCalledWith([2]);
    expect(r.notify).toHaveBeenCalledWith({ message: "Deleted forever" });
  });

  it("puts the rows back and says why when the server didn't delete", async () => {
    const r = rig({ emptyFolder: async () => { throw new Error("Couldn't empty Trash."); } });
    await runDeleteRequest(r.deps, { kind: "empty", role: "trash" });
    expect(r.notify).toHaveBeenCalledWith({ message: "Couldn't empty Trash.", level: "error" });
    expect(r.list.unhide).toHaveBeenCalledWith([1, 2, 3]);
  });
});
