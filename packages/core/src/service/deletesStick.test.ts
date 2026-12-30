import { describe, expect, it } from "vitest";
import type { ActionReport, ServerActions } from "../mail/actions";
import { reconcileExpunges } from "../mail/sync/folderSync";
import { makeStore, msg, seedGmail, seedImap } from "../store/testkit";
import { FlintError, type FlintEvent } from "../types";
import { createDraftDeletes } from "./draftDeletes";
import { createOptimistic } from "./optimistic";
import { UndoRegistry } from "./undo";

const ok: ActionReport = { ok: true, errors: [], failedMessageIds: [] };
const draftFlags = { seen: true, flagged: false, answered: false, draft: true };
const offline = () => { throw new FlintError("network", "offline"); };

function optimisticRig(gmail = false) {
  const store = makeStore();
  const s = gmail ? seedGmail(store) : seedImap(store);
  const home = "all" in s ? s.all : s.inbox;
  const [first] = store.ingestMessages(s.account.id, home.id, [msg({ uid: 1, gmMsgid: gmail ? "g1" : undefined, gmLabels: gmail ? [s.inbox.path] : undefined })]);
  const events: FlintEvent[] = [];
  const calls: string[] = [];
  let up = false;
  const act = (name: string) => async () => { if (!up) offline(); calls.push(name); return ok; };
  const actions = { trash: act("trash"), moveToInbox: act("inbox"), setSeen: act("seen") } as unknown as ServerActions;
  const o = createOptimistic({ store, emit: (e) => void events.push(e), undo: new UndoRegistry({ now: () => 0 }), actionsFor: () => actions, caller: () => undefined, now: () => 1000 });
  const trash = () => o.run({
    label: "move to Trash", local: () => store.moveThreads([first!.threadId], { kind: "trash" }), op: { kind: "trash" },
    server: (a, l) => a.trash(l), inverse: (a, l) => a.moveToInbox(l),
  });
  const view = (v: "inbox" | "trash") => store.listThreads({ view: v }).items.length;
  return { store, s, home, first: first!, events, calls, o, trash, view, connect: () => { up = true; } };
}

describe("a delete the server has just carried out", () => {
  /** The inbox as the server has it now: empty. */
  const lookAtInbox = (r: ReturnType<typeof optimisticRig>) => {
    r.store.setFolderSyncState(r.home.id, { uidValidity: 1, uidNext: 2 });
    return reconcileExpunges({ store: r.store, client: { search: async () => [] } as never, changed: () => undefined }, r.store.getFolder(r.home.id)!);
  };

  it("stays in Trash when the inbox is checked before the move is recorded", async () => {
    const r = optimisticRig();
    const actions = { trash: async () => {
      await lookAtInbox(r);
      r.store.relocateMessage(r.first.messageRowId, r.store.ensureFolderByRole(r.s.account.id, "trash").id, 7);
      return ok;
    } } as unknown as ServerActions;
    const o = createOptimistic({ store: r.store, emit: () => undefined, undo: new UndoRegistry(), actionsFor: () => actions, caller: () => undefined, now: () => 1000 });
    await o.run({ label: "move to Trash", local: () => r.store.moveThreads([r.first.threadId], { kind: "trash" }), op: { kind: "trash" }, server: (a, l) => a.trash(l) });
    expect([r.view("inbox"), r.view("trash")]).toEqual([0, 1]);
    expect(r.store.getMessage(r.first.messageRowId)).toBeTruthy();
  });

  it("mail that is gone from the server and not on its way anywhere is still removed", async () => {
    const r = optimisticRig();
    await lookAtInbox(r);
    expect([r.view("inbox"), r.view("trash")]).toEqual([0, 0]);
  });
});

describe("deletes that can't reach the server yet", () => {
  it("stay deleted and are sent once the connection is back", async () => {
    const r = optimisticRig();
    await r.trash();
    expect([r.view("inbox"), r.view("trash")]).toEqual([0, 1]);
    expect(r.events.filter((e) => e.type === "toast")).toEqual([]);
    expect(r.store.listPendingOps()).toMatchObject([{ kind: "trash", attempts: 0 }]);
    for (let i = 0; i < 5; i++) await r.o.replayPending(r.s.account.id);
    expect(r.store.listPendingOps()).toMatchObject([{ attempts: 0 }]);
    r.connect();
    await r.o.replayPending(r.s.account.id);
    expect(r.calls).toEqual(["trash"]);
    expect(r.store.listPendingOps()).toEqual([]);
  });

  it("are dropped, not sent, when undone before the connection is back", async () => {
    const r = optimisticRig();
    const { undoToken } = await r.trash();
    await r.o.undo(undoToken);
    expect(r.view("inbox")).toBe(1);
    r.connect();
    await r.o.replayPending(r.s.account.id);
    expect(r.calls).toEqual([]);
    expect(r.events.filter((e) => e.type === "toast")).toEqual([]);
  });

  it("are not reverted by a sync that still sees the old labels and flags", async () => {
    const r = optimisticRig(true);
    await r.trash();
    r.store.applyGmailLabels(r.home.id, [{ uid: 1, labels: [r.s.inbox.path] }]);
    r.store.ingestMessages(r.s.account.id, r.home.id, [msg({ uid: 1, gmMsgid: "g1", gmLabels: [r.s.inbox.path] })]);
    expect([r.view("inbox"), r.view("trash")]).toEqual([0, 1]);

    await r.o.run({ label: "mark as read", local: () => r.store.markRead([r.first.threadId], true), op: { kind: "seen", arg: true }, server: (a, l) => a.setSeen(l, true) });
    r.store.applyFlags(r.home.id, [{ uid: 1, seen: false }]);
    expect(r.store.getMessage(r.first.messageRowId)!.seen).toBe(true);
  });

  it("go back to where the server has them once the server has refused for good", async () => {
    const r = optimisticRig();
    r.store.moveThreads([r.first.threadId], { kind: "trash" });
    r.store.addPendingOp(r.s.account.id, { kind: "trash" }, [r.first.messageRowId], 0);
    const refuse = { trash: async () => ({ ok: false, errors: [], failedMessageIds: [r.first.messageRowId] }) } as unknown as ServerActions;
    const o = createOptimistic({ store: r.store, emit: () => undefined, undo: new UndoRegistry(), actionsFor: () => refuse, caller: () => undefined, now: () => 1000 });
    for (let i = 0; i < 3; i++) await o.replayPending();
    expect(r.store.listPendingOps()).toEqual([]);
    expect([r.view("inbox"), r.view("trash")]).toEqual([1, 0]);
  });
});

describe("the action queue", () => {
  const inbox = (r: ReturnType<typeof optimisticRig>) => r.o.run({
    label: "move to the inbox", local: () => r.store.moveThreads([r.first.threadId], { kind: "inbox" }), op: { kind: "move_inbox" },
    server: (a, l) => a.moveToInbox(l), inverse: (a, l) => a.trash(l),
  });

  it("follows the last move when several were made offline", async () => {
    const r = optimisticRig();
    await r.trash();
    await inbox(r);
    expect(r.store.listPendingOps()).toMatchObject([{ kind: "move_inbox" }]);
    r.connect();
    await r.o.replayPending();
    expect(r.calls).toEqual(["inbox"]);
  });

  it("goes back to the earlier move when the later one is undone", async () => {
    const r = optimisticRig();
    await r.trash();
    await r.o.undo((await inbox(r)).undoToken);
    expect(r.view("trash")).toBe(1);
    r.connect();
    await r.o.replayPending();
    expect(r.calls).toEqual(["trash"]);
  });

  it("follows the last value of a flag, and keeps a Gmail label under a later archive", () => {
    const r = optimisticRig(true);
    const id = r.first.messageRowId;
    const add = (op: Parameters<typeof r.store.addPendingOp>[1]) => r.store.getPendingOp(r.store.addPendingOp(r.s.account.id, op, [id]))!;
    add({ kind: "seen", arg: true });
    expect(r.store.supersede(add({ kind: "seen", arg: false }))).toEqual([{ op: { kind: "seen", arg: true }, messageIds: [id] }]);
    r.store.applyGmailLabels(r.home.id, [{ uid: 1, labels: ["Trips"] }]);
    const trips = r.store.getFolderByPath(r.s.account.id, "Trips")!;
    add({ kind: "move_folder", arg: trips.id });
    expect(r.store.supersede(add({ kind: "archive" }))).toEqual([]);
    expect(r.store.supersede(add({ kind: "trash" }))).toHaveLength(2);
  });

  it("forgets a message that left the store, and never reuses an id", async () => {
    const r = optimisticRig();
    await r.trash();
    const [op] = r.store.listPendingOps();
    r.store.resetFolder(r.home.id);
    const [other] = r.store.ingestMessages(r.s.account.id, r.home.id, [msg({ uid: 1, subject: "Somebody else" })]);
    expect(other!.messageRowId).toBeGreaterThan(r.first.messageRowId);
    r.store.narrowPendingOp(op!.id, [other!.messageRowId]);
    r.connect();
    await r.o.replayPending();
    expect(r.calls).toEqual([]);
    expect(r.store.listPendingOps()).toEqual([]);
    expect(r.store.addPendingOp(r.s.account.id, { kind: "trash" }, [])).toBeGreaterThan(op!.id);
  });

  it("does not send an action undone while the one before it was on its way", async () => {
    const store = makeStore();
    const s = seedImap(store);
    const [a, b] = store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 1, subject: "A" }), msg({ uid: 2, subject: "B" })]);
    const sent: number[] = [];
    let up = false;
    let release = (): void => undefined;
    const actions = { trash: async (l: { uid: number }[]) => {
      if (!up) offline();
      sent.push(l[0]!.uid);
      await new Promise<void>((resolve) => { release = resolve; });
      return ok;
    } } as unknown as ServerActions;
    const o = createOptimistic({ store, emit: () => undefined, undo: new UndoRegistry(), actionsFor: () => actions, caller: () => undefined, now: () => 1000 });
    const trash = (id: number) => o.run({ label: "t", local: () => store.moveThreads([id], { kind: "trash" }), op: { kind: "trash" }, server: (x, l) => x.trash(l), inverse: async () => ok });
    await trash(a!.threadId);
    const second = await trash(b!.threadId);
    up = true;
    const replay = o.replayPending();
    await Promise.resolve();
    await o.undo(second.undoToken);
    release();
    await replay;
    expect(sent).toEqual([1]);
    expect(store.listThreads({ view: "inbox" }).items.map((i) => i.subject)).toEqual(["B"]);
  });

  it("waits for a move that is on its way before it moves the message again", async () => {
    const r = optimisticRig();
    const order: string[] = [];
    let release = (): void => undefined;
    const actions = {
      trash: async () => { order.push("trash"); await new Promise<void>((resolve) => { release = resolve; }); r.store.relocateMessage(r.first.messageRowId, r.s.trash.id, 77); order.push("trashed"); return ok; },
      moveToInbox: async (l: { uid: number }[]) => { order.push(`inbox ${l[0]!.uid}`); return ok; },
    } as unknown as ServerActions;
    const o = createOptimistic({ store: r.store, emit: () => undefined, undo: new UndoRegistry(), actionsFor: () => actions, caller: () => undefined, now: () => 1000 });
    const first = o.run({ label: "t", local: () => r.store.moveThreads([r.first.threadId], { kind: "trash" }), op: { kind: "trash" }, server: (a, l) => a.trash(l) });
    const second = o.run({ label: "i", local: () => r.store.moveThreads([r.first.threadId], { kind: "inbox" }), op: { kind: "move_inbox" }, server: (a, l) => a.moveToInbox(l) });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(order).toEqual(["trash"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["trash", "trashed", "inbox 77"]);
  });
});

describe("draft ids", () => {
  it("are never used twice", () => {
    const store = makeStore();
    const s = seedImap(store);
    const make = () => store.createDraft({ accountId: s.account.id, from: "me@example.com" }).id;
    const first = make();
    store.deleteDraft(first);
    expect(make()).toBeGreaterThan(first);
  });
});

describe("deleting server drafts", () => {
  const rig = () => {
    const store = makeStore();
    const s = seedImap(store);
    const add = (uid: number, over = {}) => store.ingestMessages(s.account.id, s.drafts.id, [msg({ uid, messageId: `<d${uid}@x>`, subject: `Draft ${uid}`, flags: draftFlags, ...over })])[0]!;
    const drafts = () => store.listThreads({ view: "drafts" }).items.map((i) => i.subject).sort();
    const purged: unknown[] = [];
    const net = { up: true };
    const deletes = createDraftDeletes({
      store, emit: () => undefined, now: () => 1000,
      purge: async (_account, copy) => { if (!net.up) offline(); purged.push(copy.uid); },
    });
    return { store, s, add, drafts, purged, net, deletes };
  };

  it("takes them out of the list at once and off the server", async () => {
    const r = rig();
    for (const uid of [1, 2, 3]) r.add(uid);
    await Promise.all([1, 2].map((uid) => r.deletes.discard(r.s.account.id, { messageId: `d${uid}@x`, path: r.s.drafts.path, uid })));
    expect(r.drafts()).toEqual(["Draft 3"]);
    expect(r.purged.sort()).toEqual([1, 2]);
    expect(r.store.listLocalUids(r.s.drafts.id)).toEqual([3]);
  });

  it("keeps them hidden while offline, even when a sync brings a copy in, and deletes them later", async () => {
    const r = rig();
    r.net.up = false;
    await r.deletes.discard(r.s.account.id, { messageId: "d1@x", path: null, uid: null });
    r.add(1);
    expect(r.drafts()).toEqual([]);
    r.net.up = true;
    await r.deletes.replay(r.s.account.id);
    expect(r.drafts()).toEqual([]);
    expect(r.store.listLocalUids(r.s.drafts.id)).toEqual([]);
    expect(r.store.listPendingOps()).toEqual([]);
  });

  it("leaves a different draft alone when the folder was renumbered", async () => {
    const r = rig();
    r.store.setFolderSyncState(r.s.drafts.id, { uidValidity: 1 });
    r.add(1, { messageId: null });
    r.net.up = false;
    await r.deletes.discard(r.s.account.id, { messageId: null, path: r.s.drafts.path, uid: 1 });
    expect(r.drafts()).toEqual([]);
    r.store.resetFolder(r.s.drafts.id);
    r.store.setFolderSyncState(r.s.drafts.id, { uidValidity: 2 });
    r.add(1, { subject: "Keep me" });
    expect(r.drafts()).toEqual(["Keep me"]);
  });

  it("moves a conversation that is nothing but drafts to Trash, and leaves a reply draft alone", () => {
    const r = rig();
    const alone = r.add(1);
    r.store.moveThreads([alone.threadId], { kind: "trash" });
    expect(r.drafts()).toEqual([]);
    expect(r.store.listThreads({ view: "trash" }).items).toHaveLength(1);

    const [mail] = r.store.ingestMessages(r.s.account.id, r.s.inbox.id, [msg({ uid: 9, messageId: "<m9@x>", subject: "Plan" })]);
    const reply = r.add(2, { subject: "Re: Plan", inReplyTo: "<m9@x>", references: ["<m9@x>"] });
    expect(reply.threadId).toBe(mail!.threadId);
    r.store.moveThreads([mail!.threadId], { kind: "trash" });
    expect(r.store.getMessage(reply.messageRowId)!.folderId).toBe(r.s.drafts.id);
    expect(r.store.listThreads({ view: "drafts" }).items).toHaveLength(1);
  });
});
