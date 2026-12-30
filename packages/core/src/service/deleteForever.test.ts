import { describe, expect, it } from "vitest";
import type { MessageLocation } from "../store/types";
import { makeStore, msg, seedImap } from "../store/testkit";
import { FlintError, type FlintEvent } from "../types";
import type { ServiceContext } from "./context";
import { deleteForeverApi } from "./deleteForever";

function rig() {
  const store = makeStore();
  const s = seedImap(store);
  const trash = store.ensureFolderByRole(s.account.id, "trash");
  const [kept] = store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 1, messageId: "a@x" })]);
  const [doomed] = store.ingestMessages(s.account.id, trash.id, [msg({ uid: 7, messageId: "b@x", subject: "Old", references: [] })]);
  const asked: string[] = [];
  let fail: "refused" | "offline" | null = null;
  const actions = {
    deleteForever: async (locs: MessageLocation[]) => {
      asked.push(`delete ${locs.map((l) => l.uid)}`);
      const errors = fail ? locs.map((l) => ({ op: "x", messageRowId: l.messageRowId, folderPath: "", uid: l.uid, message: "no", unreachable: fail === "offline" })) : [];
      return { ok: !fail, errors, failedMessageIds: errors.map((e) => e.messageRowId) };
    },
    empty: async (f: { path: string }) => { asked.push(`empty ${f.path}`); if (fail) throw new FlintError("network", "offline"); },
  };
  const events: FlintEvent[] = [];
  let replay = async (): Promise<void> => undefined;
  const api = deleteForeverApi({ store, emit: (e: FlintEvent) => void events.push(e), optimistic: { replayPending: () => replay() }, syncs: { get: () => ({ actions }) } } as unknown as ServiceContext);
  const count = (view: "inbox" | "trash") => store.listThreads({ view }).items.length;
  return { store, s, trash, kept: kept!, doomed: doomed!, asked, events, api, count, setFail: (f: typeof fail) => { fail = f; }, setReplay: (f: typeof replay) => { replay = f; } };
}

describe("deleting for good", () => {
  it("deletes on the server, then here", async () => {
    const r = rig();
    expect(await r.api.deleteForever([r.doomed.threadId])).toEqual({ deleted: 1 });
    expect(r.asked).toEqual(["delete 7"]);
    expect([r.count("inbox"), r.count("trash")]).toEqual([1, 0]);
    expect(r.events).toMatchObject([{ type: "mail_changed" }]);
  });

  it("never touches mail outside Trash and Spam", async () => {
    const r = rig();
    await expect(r.api.deleteForever([r.kept.threadId])).rejects.toThrow("on its way to Trash");
    expect(r.asked).toEqual([]);
    expect(r.count("inbox")).toBe(1);
  });

  it("keeps everything when the server can't be reached or says no", async () => {
    const r = rig();
    for (const f of ["offline", "refused"] as const) {
      r.setFail(f);
      await expect(r.api.deleteForever([r.doomed.threadId])).rejects.toThrow();
      await expect(r.api.emptyFolder("trash")).rejects.toThrow("Couldn't empty Trash");
      expect(r.count("trash")).toBe(1);
    }
  });

  it("never empties away mail that is still on its way out of Trash", async () => {
    const r = rig();
    let op = r.store.addPendingOp(r.s.account.id, { kind: "move_inbox" }, [r.doomed.messageRowId], 1);
    await expect(r.api.emptyFolder("trash")).rejects.toThrow("Couldn't empty Trash");
    expect(r.asked).toEqual([]);
    // The server refused the move, so it no longer waits. The mail is still in Trash.
    r.setReplay(async () => r.store.removePendingOp(op));
    await expect(r.api.emptyFolder("trash")).rejects.toThrow("Couldn't empty Trash");
    expect(r.asked).toEqual([]);
    // Back online: the move goes first, then the folder is emptied.
    op = r.store.addPendingOp(r.s.account.id, { kind: "move_inbox" }, [r.doomed.messageRowId], 1);
    r.setReplay(async () => { r.asked.push("move"); r.store.removePendingOp(op); r.store.removeUids(r.trash.id, [7]); });
    await r.api.emptyFolder("trash");
    expect(r.asked).toEqual(["move", `empty ${r.trash.path}`]);
  });

  it("empties one folder and leaves the rest", async () => {
    const r = rig();
    await r.api.emptyFolder("trash");
    expect(r.asked).toEqual([`empty ${r.trash.path}`]);
    expect([r.count("inbox"), r.count("trash")]).toEqual([1, 0]);
    await expect(r.api.emptyFolder("inbox" as "trash")).rejects.toThrow();
  });
});
