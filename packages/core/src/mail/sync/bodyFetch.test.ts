import type { ImapFlow } from "imapflow";
import { describe, expect, it } from "vitest";
import { makeStore, msg, seedImap } from "../../store/testkit";
import { AccountSync } from "./accountSync";
import { RECENT_FLAG_WINDOW, syncFolder } from "./folderSync";

describe("fetchBody", () => {
  it("shares one download between callers asking for the same body at once", async () => {
    const store = makeStore();
    const s = seedImap(store);
    const [out] = store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 7 })]);
    let fetches = 0;
    const client = {
      on: () => undefined,
      connect: async () => undefined,
      close: () => undefined,
      usable: true,
      capabilities: new Set<string>(),
      getMailboxLock: async () => ({ release: () => undefined }),
      fetchOne: async () => {
        fetches += 1;
        await new Promise((r) => setTimeout(r, 5));
        return false;
      },
    } as unknown as ImapFlow;
    const sync = new AccountSync({ store, accountId: s.account.id, getAuth: async () => ({ user: "u", pass: "p" }), emit: () => undefined, dataDir: "/tmp", createClient: () => client });

    const results = await Promise.allSettled([sync.fetchBody(out!.messageRowId), sync.fetchBody(out!.messageRowId), sync.fetchBody(out!.messageRowId)]);
    expect(fetches).toBe(1);
    expect(results.every((r) => r.status === "rejected")).toBe(true);

    // Once settled, a later request downloads again.
    await sync.fetchBody(out!.messageRowId).catch(() => undefined);
    expect(fetches).toBe(2);
    await sync.stop();
  });

  it("isolates interactive body fetches onto a separate client from background work", async () => {
    const store = makeStore();
    const s = seedImap(store);
    const [m1, m2] = store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 1 }), msg({ uid: 2 })]);
    const created: { id: number; fetched: number[]; closed: boolean }[] = [];
    const sync = new AccountSync({
      store,
      accountId: s.account.id,
      getAuth: async () => ({ user: "u", pass: "p" }),
      emit: () => undefined,
      dataDir: "/tmp",
      createClient: () => {
        const rec = { id: created.length + 1, fetched: [] as number[], closed: false };
        created.push(rec);
        return {
          on: () => undefined,
          connect: async () => undefined,
          close: () => { rec.closed = true; },
          logout: async () => { rec.closed = true; },
          usable: true,
          capabilities: new Set<string>(),
          getMailboxLock: async () => ({ release: () => undefined }),
          fetchOne: async (uid: string, q: { bodyParts?: unknown[] }) => {
            rec.fetched.push(Number(uid));
            if (q.bodyParts) return { seq: 1, uid: Number(uid), bodyParts: new Map([["1", Buffer.from("hi")]]) };
            return { seq: 1, uid: Number(uid), bodyStructure: { type: "text/plain", encoding: "7bit", size: 2 } };
          },
        } as unknown as ImapFlow;
      },
    });

    await sync.fetchBody(m1!.messageRowId, { priority: "background" });
    await sync.fetchBody(m2!.messageRowId, { priority: "interactive" });
    expect(created).toHaveLength(2);
    expect(created[0]!.fetched).toEqual([1, 1]);
    expect(created[1]!.fetched).toEqual([2, 2]);
    await sync.stop();
  });

  it("caps non-MODSEQ incremental flag sync to the recent window with compressed ranges when fullFlagSync is false", async () => {
    const store = makeStore();
    const s = seedImap(store);
    const total = RECENT_FLAG_WINDOW + 50;
    const batch = Array.from({ length: total }, (_, i) => msg({ uid: i + 1 }));
    store.ingestMessages(s.account.id, s.inbox.id, batch);
    store.setFolderSyncState(s.inbox.id, { uidValidity: 1, uidNext: total + 1, syncedMinUid: 1, highestModseq: null, lastSyncAt: 1 });

    const ranges: string[] = [];
    const client = {
      mailbox: { path: "INBOX", uidValidity: 1n, uidNext: total + 1, exists: total, noModseq: true },
      fetchAll: async (range: string) => { ranges.push(range); return []; },
      search: async () => [],
    } as unknown as ImapFlow;

    await syncFolder({
      store, accountId: s.account.id, client, gmail: false, labelPaths: () => [], now: () => 100,
      initialDays: () => 30, collect: () => undefined, changed: () => undefined, progress: () => undefined,
      fullFlagSync: false,
    }, s.inbox);

    expect(ranges).toEqual([`51:${total}`]);
  });
});
