import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImapFlow } from "imapflow";
import { describe, expect, it, vi } from "vitest";
import { replaceDraft } from "../mail/send";
import { memorySecrets } from "../platform";
import { makeStore, me, msg, person, seedImap, T0 } from "../store/testkit";
import type { FlintEvent } from "../types";
import { actionsApi } from "./actions";
import { createContext, type ServiceContext } from "./context";
import { createSendJob } from "./send";

const refused: string[] = [];
vi.mock("../mail/connect", async (real) => ({ ...(await real<typeof import("../mail/connect")>()), resolveAuth: async () => ({ user: "me", pass: "x" }) }));
vi.mock("../mail/bridgeSmtp", () => ({ openSmtp: async (account: { smtpSecure: boolean }) => ({ transport: { sendMail: async () => ({ rejected: refused }), close: () => undefined }, smtpSecure: account.smtpSecure }) }));

function rig(receipts: object = { isConfigured: () => false }) {
  const store = makeStore();
  const s = seedImap(store);
  const events: FlintEvent[] = [];
  const client = { append: async () => ({ uid: 1 }), search: async () => [], getMailboxLock: async () => ({ release: () => undefined }), mailbox: { exists: 0 } } as unknown as ImapFlow;
  const sync = { run: (fn: (c: ImapFlow) => unknown) => fn(client), syncFolderNow: async () => undefined, syncNow: async () => undefined, actions: {} };
  const ctx = {
    store, emit: (e: FlintEvent) => void events.push(e), now: () => T0, getSettings: () => store.getSettings(), syncs: { get: () => sync },
    platform: { dataDir: mkdtempSync(join(tmpdir(), "flint-after-")), secrets: memorySecrets() }, scheduler: { poke: () => undefined }, receipts,
  } as unknown as ServiceContext;
  return { store, s, ctx, events };
}

describe("after the mail left", () => {
  it("keeps a draft for the recipients the server refused, and says so", async () => {
    refused.splice(0, refused.length, "nobody@example.com");
    const r = rig();
    const draft = r.store.createDraft({ accountId: r.s.account.id, from: r.s.account.email, to: [person("Dana"), { name: "", address: "nobody@example.com" }], subject: "Plan", html: "<p>Hi</p>" });
    const row = r.store.createScheduledSend({ draftId: draft.id, sendAt: T0 });
    await createSendJob(r.ctx)(draft.id, row.id);
    const kept = r.store.listDrafts().filter((d) => d.id !== draft.id);
    expect(kept).toMatchObject([{ to: [{ address: "nobody@example.com" }], subject: "Plan", html: "<p>Hi</p>" }]);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "toast", level: "error", message: expect.stringMatching(/nobody@example\.com.*A copy for the rest is in Drafts/) }));
  });

  it("counts as sent when only the receipts note could not be written", async () => {
    refused.length = 0;
    const r = rig({ isConfigured: () => false, recordUntracked: () => { throw new Error("disk full"); } });
    const draft = r.store.createDraft({ accountId: r.s.account.id, from: r.s.account.email, to: [person("Dana")], subject: "Plan", html: "<p>Hi</p>", track: true });
    const row = r.store.createScheduledSend({ draftId: draft.id, sendAt: T0 });
    await expect(createSendJob(r.ctx)(draft.id, row.id)).resolves.toMatchObject({ messageId: expect.any(String) });
  });
});

it("reports an autosaved copy it could not remove, so it is deleted later", async () => {
  const client = { append: async () => ({ uid: 9, uidValidity: 77n }) } as unknown as ImapFlow;
  let calls = 0;
  const runner = { run: async <T,>(fn: (c: ImapFlow) => Promise<T>) => { if (++calls > 1) throw new Error("connection lost"); return fn(client); } };
  const old = { messageId: "d@x", path: "Drafts", uid: 4, uidValidity: null };
  const left: unknown[] = [];
  expect(await replaceDraft(runner as never, "Drafts", old, Buffer.from("x"), null, (c) => left.push(c))).toBe(9);
  expect(left).toEqual([{ ...old, uidValidity: 77 }]);
});

const offline = () => {
  const dir = mkdtempSync(join(tmpdir(), "flint-wake-"));
  const ctx = createContext({ dataDir: dir, downloadsDir: dir, secrets: memorySecrets(), appVersion: "0", openExternal: async () => undefined, openPath: async () => undefined, notify: () => undefined }, { dbPath: ":memory:", now: () => T0 });
  return { ctx, s: seedImap(ctx.store) };
};

it("moves mail to a category and takes it back", async () => {
  const { ctx, s } = offline();
  const [m] = ctx.store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 1, messageId: "k@x", from: [person("TableKeep")], to: [me()], subject: "Booked" })]);
  const api = actionsApi(ctx);
  const project = ctx.store.createProject("Japan");
  await api.setProject([m!.threadId], project.id);
  ctx.store.setProjectSort(project.id, "smart", "");
  ctx.store.saveProjectGroups(ctx.store.sortableProjects().find((p) => p.id === project.id)!, ["Dining", "Other"], new Map([[m!.threadId, { category: "Dining", subcategory: null }]]));
  const group = () => ctx.store.projectGroups(project.id).get(m!.threadId);
  const { undoToken } = await api.moveToProjectCategory(project.id, [m!.threadId], { category: "Dining", subcategory: "Kyoto" });
  expect(group()).toEqual({ category: "Dining", subcategory: "Kyoto" });
  await api.undo(undoToken);
  expect(group()).toEqual({ category: "Dining", subcategory: null });
});

it("remembers offline that a woken conversation is unread", async () => {
  const { ctx, s } = offline();
  const [m] = ctx.store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 1, messageId: "w@x", from: [person("Dana")], to: [me()], subject: "Lunch", flags: { seen: true, flagged: false, answered: false, draft: false } })]);
  ctx.store.snooze([m!.threadId], T0 - 1);
  await ctx.scheduler.start();
  expect(ctx.store.db.prepare("SELECT kind, arg FROM pending_ops").all()).toMatchObject([{ kind: "seen", arg: "false" }]);
  ctx.scheduler.stop();
});
