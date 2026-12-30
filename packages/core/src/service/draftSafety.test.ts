import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImapFlow } from "imapflow";
import { describe, expect, it } from "vitest";
import { sendUntracked, type Smtp } from "../mail/send";
import { makeStore, me, msg, person, seedGmail, T0 } from "../store/testkit";
import type { FlintEvent } from "../types";
import { draftsApi } from "./compose-drafts";
import { createServerDrafts } from "./compose-server-drafts";
import type { ServiceContext } from "./context";
import { createSendJob } from "./send";

/** The parts of the service that writing mail touches, over a Gmail server that holds `onServer` (folder path to UIDs). */
function rig(onServer: Record<string, number[]> = {}) {
  const store = makeStore();
  const s = seedGmail(store);
  const events: FlintEvent[] = [];
  let open = "";
  const client = {
    getMailboxLock: async (path: string) => { open = path; return { release: () => undefined }; },
    get mailbox() { return { exists: 0 }; },
    search: async () => onServer[open] ?? [],
  } as unknown as ImapFlow;
  const sync = { run: (fn: (c: ImapFlow) => unknown) => fn(client), syncFolderNow: async () => undefined, syncNow: async () => undefined, actions: {} };
  const discarded: unknown[] = [];
  const ctx = {
    store, emit: (e: FlintEvent) => void events.push(e), now: () => T0, caller: () => undefined, getSettings: () => store.getSettings(),
    ensureBodies: async () => undefined, syncs: { get: () => sync }, platform: { dataDir: mkdtempSync(join(tmpdir(), "flint-safe-")) },
    scheduler: { poke: () => undefined }, receipts: { isConfigured: () => false }, draftDeletes: { discard: async (_a: string, c: unknown) => { discarded.push(c); } },
  } as unknown as ServiceContext;
  const add = (over: object = {}) => store.ingestMessages(s.account.id, s.all.id, [msg({
    uid: 5, gmMsgid: "g5", gmLabels: [s.drafts.path], messageId: "d5@x", from: [me()], to: [person("Dana")], subject: "Re: Plan", flags: { seen: true, flagged: false, answered: false, draft: true }, ...over,
  })])[0]!.messageRowId;
  return { store, s, ctx, events, discarded, add, api: draftsApi(ctx, createServerDrafts(ctx)) };
}

describe("opening a draft that is only on the server", () => {
  it("opens a Gmail draft found in All Mail", async () => {
    const r = rig({ "[Gmail]/Drafts": [3], "[Gmail]/All Mail": [5] });
    const draft = await r.api.openServerDraft(r.add({ textBody: "half a thought" }));
    expect(draft.html).toContain("half a thought");
    expect(r.store.getDraftMeta(draft.id)).toMatchObject({ serverUid: 3, serverMessageId: "d5@x" });
  });

  it("refuses when the text could not be loaded, so an empty draft never replaces it", async () => {
    const r = rig({ "[Gmail]/Drafts": [3], "[Gmail]/All Mail": [5] });
    await expect(r.api.openServerDraft(r.add())).rejects.toMatchObject({ code: "network" });
    expect(r.store.listDrafts()).toEqual([]);
  });

  it("refuses the old text of a draft that was edited in another app", async () => {
    const r = rig({ "[Gmail]/Drafts": [7], "[Gmail]/All Mail": [6] });
    await expect(r.api.openServerDraft(r.add({ textBody: "old" }))).rejects.toMatchObject({ message: expect.stringMatching(/changed in another app/) });
    expect(r.store.listDrafts()).toEqual([]);
  });

  it("makes one draft when it is opened twice at once", async () => {
    const r = rig({ "[Gmail]/Drafts": [3], "[Gmail]/All Mail": [5] });
    const id = r.add({ textBody: "half a thought" });
    const [a, b] = await Promise.all([r.api.openServerDraft(id), r.api.openServerDraft(id)]);
    expect(a!.id).toBe(b!.id);
    expect(r.store.listDrafts()).toHaveLength(1);
  });

  it("says so when it was sent or deleted elsewhere, and takes it off the list", async () => {
    const r = rig();
    const id = r.add({ textBody: "gone" });
    expect(r.store.listThreads({ view: "drafts" }).items).toHaveLength(1);
    await expect(r.api.openServerDraft(id)).rejects.toMatchObject({ code: "not_found", message: "That draft was already sent or deleted." });
    expect(r.store.listThreads({ view: "drafts" }).items).toEqual([]);
    expect(r.store.listDrafts()).toEqual([]);
  });
});

describe("a reply started in another app", () => {
  it("is listed with its conversation until a draft here stands for it", async () => {
    const r = rig({ "[Gmail]/Drafts": [3], "[Gmail]/All Mail": [5] });
    r.store.ingestMessages(r.s.account.id, r.s.all.id, [msg({ uid: 4, gmMsgid: "g4", gmThrid: "t", gmLabels: ["INBOX"], messageId: "a@x", from: [person("Dana")], to: [me()], subject: "Plan" })]);
    const id = r.add({ gmThrid: "t", textBody: "on my phone", snippet: "on my phone" });
    const thread = () => r.store.getThreadRows(r.store.getMessage(id)!.threadId)!;
    expect(thread().messages).toHaveLength(1);
    expect(thread().serverDrafts).toMatchObject([{ messageId: id, to: [{ address: person("Dana").address }], snippet: "on my phone" }]);
    await r.api.openServerDraft(id);
    expect(thread().serverDrafts).toEqual([]);
    expect(thread().draftIds).toHaveLength(1);
  });
});

describe("forwarding", () => {
  it("waits for the message instead of forwarding an empty one", async () => {
    const r = rig();
    const id = r.add({ gmLabels: ["INBOX"], flags: { seen: true, flagged: false, answered: false, draft: false } });
    await expect(r.api.createDraft({ mode: "forward", messageId: id })).rejects.toMatchObject({ code: "network" });
    expect(r.store.listDrafts()).toEqual([]);
  });
});

describe("sending again after an error", () => {
  it("does not send twice when the first try is already in Sent", async () => {
    const r = rig({ "[Gmail]/Sent Mail": [8] });
    const draft = r.store.createDraft({ accountId: r.s.account.id, from: r.s.account.email, to: [person("Dana")], subject: "Once" });
    const row = r.store.createScheduledSend({ draftId: draft.id, sendAt: T0 });
    r.store.updateScheduled(row.id, { attempts: 1, messageId: "once@x" });
    // A real send would fail here: there are no credentials to open a connection with.
    expect(await createSendJob(r.ctx)(draft.id, row.id)).toEqual({ messageId: "once@x" });
  });
});

describe("sending again with receipts to several people", () => {
  it("does not take one copy in Sent as proof that everyone got it", async () => {
    const r = rig({ "[Gmail]/Sent Mail": [8] });
    const draft = r.store.createDraft({ accountId: r.s.account.id, from: r.s.account.email, to: [person("Dana"), person("Carla")], subject: "Twice", track: true });
    const row = r.store.createScheduledSend({ draftId: draft.id, sendAt: T0 });
    r.store.updateScheduled(row.id, { attempts: 1, messageId: "twice@x" });
    await expect(createSendJob(r.ctx)(draft.id, row.id)).rejects.toThrow();
  });
});

describe("recipients the server refuses", () => {
  it("are reported while the others get the mail", async () => {
    const transport = { sendMail: async () => ({ rejected: ["nobody@example.com"] }) } as unknown as Smtp;
    const out = await sendUntracked(transport, { message: { from: me(), to: [person("Dana"), { name: "", address: "nobody@example.com" }], subject: "Hi", html: "<p>Hi</p>" }, folders: { provider: "imap", sentPath: null } });
    expect(out.failed.map((f) => f.address)).toEqual(["nobody@example.com"]);
  });
});
