import { describe, expect, it } from "vitest";
import type { ServerActions } from "../mail/actions";
import { makeStore, me, msg, seedGmail, seedImap } from "../store/testkit";
import { inverseMove } from "./actionOps";

const ok = { ok: true, errors: [], failedMessageIds: [] };

function rig(gmail: boolean) {
  const store = makeStore();
  const s = gmail ? seedGmail(store) : seedImap(store);
  const calls: string[] = [];
  const say = (name: string) => async (locs: { uid: number }[], folderId?: number) => { calls.push(`${name}${folderId === undefined ? "" : `:${folderId}`} ${locs.map((l) => l.uid)}`); return ok; };
  const actions = { moveToInbox: say("inbox"), trash: say("trash"), spam: say("spam"), archive: say("archive"), moveToFolder: say("folder") } as unknown as ServerActions;
  return { store, s, calls, actions };
}

describe("undoing a move", () => {
  it("brings the replies you sent back to Sent", async () => {
    const { store, s, calls, actions } = rig(false);
    const [a] = store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 1, messageId: "a@x" })]);
    store.ingestMessages(s.account.id, s.sent.id, [msg({ uid: 9, messageId: "b@x", inReplyTo: "a@x", references: ["a@x"], from: [me()] })]);
    const r = store.moveThreads([a!.threadId], { kind: "trash" });
    expect(r.locations).toHaveLength(2);
    await inverseMove(store)(actions, r.locations, r.snapshot);
    expect(calls.sort()).toEqual([`folder:${s.sent.id} 9`, "inbox 1"]);
  });

  it("brings Gmail mail sent to yourself back to the inbox, and sent mail out of Trash", async () => {
    const { store, s, calls, actions } = rig(true);
    const all = "all" in s ? s.all : s.inbox;
    const out = store.ingestMessages(s.account.id, all.id, [
      msg({ uid: 1, gmMsgid: "1", gmThrid: "1", gmLabels: [s.inbox.path, s.sent.path] }), msg({ uid: 2, gmMsgid: "2", gmThrid: "2", gmLabels: [s.sent.path] }),
    ]);
    const r = store.moveThreads(out.map((o) => o.threadId), { kind: "trash" });
    await inverseMove(store)(actions, r.locations, r.snapshot);
    expect(calls.sort()).toEqual(["archive 2", "inbox 1"]);
  });
});

describe("pinning", () => {
  it("sticks on a conversation that is only a draft", () => {
    const { store, s } = rig(false);
    const [d] = store.ingestMessages(s.account.id, s.drafts.id, [msg({ uid: 1, flags: { seen: true, flagged: false, answered: false, draft: true } })]);
    store.setPinned([d!.threadId], true);
    expect(store.getThreadRows(d!.threadId)?.pinned).toBe(true);
  });
});
