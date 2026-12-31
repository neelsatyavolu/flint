import { describe, expect, it } from "vitest";
import { makeStore, msg, person, seedGmail, seedImap } from "./testkit";
import type { Store } from "./index";

const GMAIL = "me@gmail.com";
const koko = person("Koko");
const mine = { name: "Me", address: GMAIL };

function seedSender(store: Store) {
  const account = store.createAccount({
    email: GMAIL, name: "Me", provider: "gmail", authKind: "oauth_google", username: GMAIL, sendOnly: true,
    imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.gmail.com", smtpPort: 465, smtpSecure: true,
  });
  return { account, sent: store.ensureFolderByRole(account.id, "sent") };
}

function setup() {
  const store = makeStore();
  const main = seedImap(store, "me@example.com");
  const other = seedGmail(store, "work@gmail.com");
  const sender = seedSender(store);
  return { store, main, other, sender };
}
const offer = (uid = 1) => msg({ uid, messageId: "offer@tours", subject: "Tour", from: [koko], to: [mine] });
const reply = (uid = 7) => msg({ uid, messageId: "yes@gmail", inReplyTo: "offer@tours", references: ["ask@gmail", "offer@tours"], subject: "Re: Tour", from: [mine], to: [koko], flags: { seen: true, flagged: false, answered: false, draft: false } });
const ids = (store: Store, threadId: number) => store.getThreadRows(threadId)?.messages.map((m) => m.messageId);
const list = (store: Store, view: "inbox" | "sent" | "trash" | "archive", accountId?: string) => store.listThreads({ view, ...(accountId ? { accountId } : {}) }).items.map((t) => t.id);

describe("replies sent from a send-only account", () => {
  it("join the conversation they answer, in another account", () => {
    const { store, main, sender } = setup();
    const [a] = store.ingestMessages(main.account.id, main.inbox.id, [offer()]);
    const [b] = store.ingestMessages(sender.account.id, sender.sent.id, [reply()]);
    expect(b!.threadId).toBe(a!.threadId);
    expect(ids(store, a!.threadId)).toEqual(["offer@tours", "yes@gmail"]);
    expect(store.getThreadRows(a!.threadId)!.accountId).toBe(main.account.id);
    // One row in the inbox and in both accounts' lists.
    expect(list(store, "inbox")).toEqual([a!.threadId]);
    expect(list(store, "sent", sender.account.id)).toEqual([a!.threadId]);
  });

  it("are picked up when the mail they answer, or its answer, arrives later", () => {
    const { store, main, sender } = setup();
    const [sent] = store.ingestMessages(sender.account.id, sender.sent.id, [reply()]);
    const [a] = store.ingestMessages(main.account.id, main.inbox.id, [offer()]);
    expect(a!.mergedThreadIds).toEqual([sent!.threadId]);
    // An answer that names only my reply.
    const [c] = store.ingestMessages(main.account.id, main.inbox.id, [msg({ uid: 2, messageId: "ok@tours", inReplyTo: "yes@gmail", from: [koko], to: [mine], subject: "Re: Tour" })]);
    expect(c!.threadId).toBe(a!.threadId);
    expect(ids(store, a!.threadId)).toHaveLength(3);
  });

  it("include the message that started the conversation, read after the answer to it", () => {
    const { store, main, sender } = setup();
    const [a] = store.ingestMessages(main.account.id, main.inbox.id, [{ ...offer(), references: ["ask@gmail"] }]);
    const [s] = store.ingestMessages(sender.account.id, sender.sent.id, [msg({ uid: 3, messageId: "ask@gmail", from: [mine], to: [koko], subject: "Tour" })]);
    expect(s!.threadId).toBe(a!.threadId);
  });

  it("join Gmail conversations too, and never merge two receiving accounts", () => {
    const { store, main, other, sender } = setup();
    const [a] = store.ingestMessages(main.account.id, main.inbox.id, [offer()]);
    const [g] = store.ingestMessages(other.account.id, other.all.id, [{ ...offer(), gmMsgid: "1", gmThrid: "9", gmLabels: ["INBOX"] }]);
    const [s] = store.ingestMessages(sender.account.id, sender.sent.id, [reply()]);
    expect(g!.threadId).not.toBe(a!.threadId);
    expect([a!.threadId, g!.threadId]).toContain(s!.threadId);
    expect(store.getThreadRows(a!.threadId)).not.toBeNull();
    expect(store.getThreadRows(g!.threadId)).not.toBeNull();
    const [lone] = store.ingestMessages(sender.account.id, sender.sent.id, [msg({ uid: 8, messageId: "new@gmail", from: [mine], to: [koko], subject: "Another" })]);
    const [ans] = store.ingestMessages(other.account.id, other.all.id, [{ ...msg({ uid: 3, messageId: "re-new@tours", inReplyTo: "new@gmail", from: [koko], to: [mine] }), gmMsgid: "2", gmThrid: "10", gmLabels: ["INBOX"] }]);
    expect(ans!.mergedThreadIds).toEqual([lone!.threadId]);
    expect(ids(store, ans!.threadId)).toEqual(["new@gmail", "re-new@tours"]);
  });

  it("already stored apart are joined once", () => {
    const { store, main, sender } = setup();
    const [a] = store.ingestMessages(main.account.id, main.inbox.id, [offer()]);
    const [b] = store.ingestMessages(sender.account.id, sender.sent.id, [reply()]);
    // As an older version kept it.
    store.db.exec(`INSERT INTO threads (id, account_id, thread_key, subject) VALUES (99, '${sender.account.id}', 'mid:ask@gmail', 'Re: Tour'); UPDATE messages SET thread_id = 99 WHERE id = ${b!.messageRowId}`);
    expect(store.joinSentReplies(sender.account.id).sort()).toEqual([a!.threadId, 99].sort());
    expect(ids(store, a!.threadId)).toHaveLength(2);
    expect(store.joinSentReplies(sender.account.id)).toEqual([]);
  });

  it("go to Trash with the conversation and come back to Sent", () => {
    const { store, main, sender } = setup();
    const [a] = store.ingestMessages(main.account.id, main.inbox.id, [offer()]);
    store.ingestMessages(sender.account.id, sender.sent.id, [reply()]);
    store.moveThreads([a!.threadId], { kind: "archive" });
    expect(list(store, "sent")).toEqual([a!.threadId]);
    const { snapshot } = store.moveThreads([a!.threadId], { kind: "trash" });
    expect([list(store, "sent"), list(store, "archive"), list(store, "trash")]).toEqual([[], [], [a!.threadId]]);
    store.restoreSnapshot(snapshot);
    expect(list(store, "sent")).toEqual([a!.threadId]);
    for (const bin of ["trash", "spam"] as const) {
      store.moveThreads([a!.threadId], { kind: bin });
      store.moveThreads([a!.threadId], { kind: "inbox" });
      expect([list(store, "inbox"), list(store, "sent"), list(store, "trash")]).toEqual([[a!.threadId], [a!.threadId], []]);
    }
  });

  it("outlive the account they answered, and leave with their own", () => {
    const { store, main, sender } = setup();
    const [a] = store.ingestMessages(main.account.id, main.inbox.id, [offer()]);
    const left = reply();
    store.ingestMessages(sender.account.id, sender.sent.id, [left]);
    store.deleteAccount(main.account.id);
    expect(store.getThreadRows(a!.threadId)).toMatchObject({ accountId: sender.account.id, messages: [{ messageId: "yes@gmail" }] });
    // Listed as what is left of it, not by the mail that went with the account.
    expect(store.listThreads({ view: "sent" }).items[0]).toMatchObject({ subject: "Re: Tour", lastDate: left.date });

    const two = setup();
    const [t] = two.store.ingestMessages(two.main.account.id, two.main.inbox.id, [offer()]);
    const answer = reply();
    two.store.ingestMessages(two.sender.account.id, two.sender.sent.id, [answer]);
    two.store.deleteAccount(two.sender.account.id);
    expect(ids(two.store, t!.threadId)).toEqual(["offer@tours"]);
    expect(two.store.listThreads({ view: "inbox" }).items[0]!.lastDate).toBeLessThan(answer.date);
  });

  it("are one message when the server's copy of a kept one arrives", () => {
    const { store, sender } = setup();
    const uid = store.sentCopyUid(sender.sent.id, "yes@gmail");
    expect(uid).toBe(-1);
    const [kept] = store.ingestMessages(sender.account.id, sender.sent.id, [{ ...reply(uid), textBody: "Yes please", htmlBody: null }]);
    const [server] = store.ingestMessages(sender.account.id, sender.sent.id, [reply(41)]);
    expect(server).toMatchObject({ isNew: false, messageRowId: kept!.messageRowId });
    expect(store.getMessage(kept!.messageRowId)).toMatchObject({ uid: 41, bodyLoaded: true, text: "Yes please" });
    expect(store.sentCopyUid(sender.sent.id, "<yes@gmail>")).toBe(41);
    expect(store.sentCopyUid(sender.sent.id, "next@gmail")).toBe(-1);
  });

  it("stay in Trash when the server's copy arrives after they were deleted here", () => {
    const { store, sender } = setup();
    const [kept] = store.ingestMessages(sender.account.id, sender.sent.id, [reply(-1)]);
    store.moveThreads([kept!.threadId], { kind: "trash" });
    store.ingestMessages(sender.account.id, sender.sent.id, [reply(41)]);
    expect([list(store, "sent"), list(store, "trash")]).toEqual([[], [kept!.threadId]]);
  });

  it("that only this computer has survive the server renumbering its folder", () => {
    const { store, sender } = setup();
    const [kept] = store.ingestMessages(sender.account.id, sender.sent.id, [reply(-1)]);
    const [server] = store.ingestMessages(sender.account.id, sender.sent.id, [msg({ uid: 5, messageId: "other@gmail", from: [mine], to: [koko], subject: "Other" })]);
    store.resetFolder(sender.sent.id);
    expect(list(store, "sent")).toEqual([kept!.threadId]);
    expect(store.getMessage(server!.messageRowId)).toBeNull();
  });

  it("are not read back once deleted for good", () => {
    const { store, sender } = setup();
    const [sent] = store.ingestMessages(sender.account.id, sender.sent.id, [reply()]);
    store.forgetSentCopies([sent!.messageRowId]);
    expect(store.withoutForgotten(sender.account.id, [reply(), offer()]).map((m) => m.messageId)).toEqual(["offer@tours"]);
  });
});
