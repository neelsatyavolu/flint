import { describe, expect, it } from "vitest";
import { makeStore, msg, person, seedImap, T0 } from "./testkit";

/** Deterministic pseudo-random numbers, so a failure can be repeated. */
function random(seed: number): () => number {
  let x = seed;
  return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
}

describe("newest page shortcut", () => {
  it.each([1, 2, 3, 4])("gives the same page as reading everything (seed %i)", (seed) => {
    const store = makeStore();
    const s = seedImap(store);
    const archive = store.ensureFolderByRole(s.account.id, "archive");
    const rnd = random(seed);
    const batches = new Map<number, ReturnType<typeof msg>[]>();
    for (let uid = 1; uid <= 900; uid++) {
      const thread = Math.floor(rnd() * 400);
      const folder = [archive.id, archive.id, archive.id, s.inbox.id, s.sent.id][Math.floor(rnd() * 5)]!;
      batches.set(folder, [...(batches.get(folder) ?? []), msg({
        uid, messageId: `m${uid}@x`, references: [`root${thread}@x`], subject: `Thread ${thread}`, from: [person(`P${uid % 9}`)],
        date: T0 + Math.floor(rnd() * 1e9), flags: { seen: rnd() > 0.4, flagged: false, answered: false, draft: rnd() > 0.97 },
      })]);
    }
    for (const [folder, list] of batches) store.ingestMessages(s.account.id, folder, list, { evaluate: false });
    if (seed % 2 === 0) store.db.exec(`UPDATE threads SET resurfaced_at = ${T0 + 2e9} WHERE id % 97 = 0`);
    const cases = [{ view: "archive" as const }, ...["is:unread", "is:read", "in:archive is:unread", "-has:attachment"].map((search) => ({ view: "search" as const, search }))];
    const pages = () => cases.map((q) => store.listThreads({ ...q, limit: 20 }));
    const quick = pages();
    const all = cases.map((q) => store.listThreads({ ...q, limit: 200 }));
    quick.forEach((page, i) => expect(page.items).toEqual(all[i]!.items.slice(0, 20)));
  });
});

describe("search filters the list once ignored", () => {
  it("finds by file name, size and muted", () => {
    const store = makeStore();
    const s = seedImap(store);
    const [a, b] = store.ingestMessages(s.account.id, s.inbox.id, [
      msg({ uid: 1, subject: "Contract", size: 5_000_000, attachments: [{ part: "2", filename: "signed.pdf", contentType: "application/pdf", size: 9, contentId: null, inline: false }] }),
      msg({ uid: 2, subject: "Hello", size: 900 }),
    ]);
    const found = (search: string) => store.listThreads({ view: "search", search }).items.map((i) => i.id);
    expect(found("filename:pdf")).toEqual([a!.threadId]);
    expect(found("-filename:pdf")).toEqual([b!.threadId]);
    expect(found("larger:1m")).toEqual([a!.threadId]);
    expect(found("smaller:1m")).toEqual([b!.threadId]);
    expect(found("is:muted")).toEqual([]);
  });

  it("still finds an address by name parts, quotes and exact address, and never by JSON keys", () => {
    const store = makeStore();
    const s = seedImap(store);
    const [a] = store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 1, from: [{ name: 'Ann "Bo" Lee', address: "ann@facebook.example" }] })]);
    const found = (search: string) => store.listThreads({ view: "search", search }).items.map((i) => i.id);
    for (const q of ["from:book", "from:lee", 'from:"Lee ann@"', "from:ANN@facebook.example"]) expect(found(q), q).toEqual([a!.threadId]);
    expect(found("from:address")).toEqual([]);
    expect(found("from:name")).toEqual([]);
  });
});
