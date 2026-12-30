import { describe, expect, it } from "vitest";
import { DAY, makeStore, me, msg, person, seedGmail, seedImap, T0 } from "./testkit";

describe("sidebar data", () => {
  it("counts unread inbox threads per account, with folders and badges", () => {
    const store = makeStore();
    const a = seedImap(store, "a@example.com");
    const b = seedGmail(store, "b@gmail.com");
    store.ingestMessages(a.account.id, a.inbox.id, [
      msg({ uid: 1, subject: "one", from: [person("A")] }), msg({ uid: 2, subject: "two", from: [person("B")] }),
      msg({ uid: 3, subject: "read", from: [person("C")], flags: { seen: true, flagged: true, answered: false, draft: false } }),
    ]);
    store.ingestMessages(a.account.id, a.spam.id, [msg({ uid: 1, subject: "junk" })]);
    store.ingestMessages(b.account.id, b.all.id, [msg({ uid: 1, gmMsgid: "1", gmThrid: "T", subject: "gmail one", gmLabels: ["INBOX"] })]);
    const [snoozed] = store.ingestMessages(a.account.id, a.inbox.id, [msg({ uid: 9, subject: "later", from: [person("D")] })]);
    store.snooze([snoozed!.threadId], Date.now() + DAY);
    store.createDraft({ accountId: a.account.id, from: "a@example.com" });
    const d = store.createDraft({ accountId: a.account.id, from: "a@example.com", subject: "x" });
    store.createScheduledSend({ draftId: d.id, sendAt: 1 });
    store.createScheduledSend({ draftId: d.id, sendAt: 2, status: "awaiting_approval" });

    const side = store.getSidebarData();
    expect(side.accounts.map((x) => [x.account.email, x.inboxUnread])).toEqual([["a@example.com", 2], ["b@gmail.com", 1]]);
    expect(side.accounts[0]!.folders.map((f) => f.path)).toContain("INBOX");
    expect(side.counts).toEqual({ inbox: 3, pinned: 1, drafts: 1, snoozed: 1, scheduled: 1, awaitingApproval: 1, spam: 1 });
  });

  it("ignores disabled accounts in badge counts", () => {
    const store = makeStore();
    const a = seedImap(store);
    store.ingestMessages(a.account.id, a.inbox.id, [msg({ uid: 1 })]);
    store.updateAccount(a.account.id, { enabled: false });
    expect(store.getSidebarData().counts.inbox).toBe(0);
  });

  it("focusedInboxUnreadCount matches listThreads({ view: 'inbox', focused: true, unreadOnly: true })", () => {
    const store = makeStore();
    const a = seedImap(store, "a@example.com");
    const b = seedImap(store, "b@example.com");
    const seen = { seen: true, flagged: false, answered: false, draft: false };
    store.blockSender("blocked@spam.example");
    const now = T0 + 10 * DAY;

    const [p1, p2, , , , snoozed, projUnread, projRead] = store.ingestMessages(a.account.id, a.inbox.id, [
      msg({ uid: 1, subject: "people unread 1", from: [person("Ann")] }),
      msg({ uid: 2, subject: "people unread 2", from: [person("Bob")] }),
      msg({ uid: 3, subject: "people read", from: [person("Cal")], flags: seen }),
      msg({ uid: 4, subject: "newsletter", from: [person("News", "news@brand.com")], headers: { "list-id": "<n>" } }),
      msg({ uid: 5, subject: "blocked", from: [person("Bad", "blocked@spam.example")] }),
      msg({ uid: 6, subject: "snoozed", from: [person("Dan")] }),
      msg({ uid: 7, subject: "project unread", from: [person("Eve")] }),
      msg({ uid: 8, subject: "project read", from: [person("Fay")], flags: seen }),
      msg({ uid: 9, subject: "server draft", from: [person("Gus")], flags: { seen: false, flagged: false, answered: false, draft: true } }),
    ]);
    store.ingestMessages(b.account.id, b.inbox.id, [msg({ uid: 1, subject: "hidden account", from: [person("Hal")] })]);
    store.updateAccount(b.account.id, { showInUnified: false });
    store.snooze([snoozed!.threadId], now + DAY);
    const project = store.createProject("Trip", now);
    store.setProject([projUnread!.threadId, projRead!.threadId], project.id);

    const listed = store.listThreads({ view: "inbox", focused: true, unreadOnly: true, limit: 200 }, now).items;
    expect(store.focusedInboxUnreadCount(now)).toBe(listed.length);
    expect(store.focusedInboxUnreadCount(now)).toBe(3); // p1, p2, projUnread
    // Marking p1 read drops both counts in lockstep
    store.markRead([p1!.threadId], true);
    expect(store.focusedInboxUnreadCount(now)).toBe(2);
    expect(store.listThreads({ view: "inbox", focused: true, unreadOnly: true, limit: 200 }, now).items).toHaveLength(2);
    // Unsnoozing brings snoozed back into both
    expect(p2!.threadId).toBeGreaterThan(0);
    store.unsnooze([snoozed!.threadId]);
    expect(store.focusedInboxUnreadCount(now)).toBe(3);
  });
});

describe("home data", () => {
  it("assembles the home screen lists", () => {
    const store = makeStore();
    const s = seedImap(store);
    store.updateAccount(s.account.id, { name: "Neel Satyavolu" });
    store.ingestMessages(s.account.id, s.inbox.id, [
      msg({ uid: 1, subject: "friend", from: [person("Friend")] }),
      msg({ uid: 2, subject: "bot", from: [person("Bot", "noreply@x.com")] }),
      msg({ uid: 3, subject: "starred", from: [person("Pal")], flags: { seen: true, flagged: true, answered: false, draft: false } }),
    ]);
    const [sent] = store.ingestMessages(s.account.id, s.sent.id, [msg({ uid: 1, messageId: "s@x", subject: "waiting", from: [me()], to: [person("Carla")], flags: { seen: true, flagged: false, answered: false, draft: false } })]);
    store.createReminder({ accountId: s.account.id, threadId: sent!.threadId, messageId: "s@x", remindAt: T0 + DAY });
    store.createTracked({ accountId: s.account.id, ref: "r", messageId: "s@x", threadId: sent!.threadId, subject: "waiting", sentAt: T0, recipients: [{ email: "carla@example.org", token: "t" }] });
    const d = store.createDraft({ accountId: s.account.id, from: "me@example.com" });
    store.createScheduledSend({ draftId: d.id, sendAt: 5 });
    const snooze = store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 4, subject: "soon", from: [person("Z")] })])[0]!;
    const now = new Date(2026, 9, 25, 9, 0, 0).getTime();
    store.snooze([snooze.threadId], new Date(2026, 9, 25, 15, 0, 0).getTime());

    const home = store.getHomeData(now);
    expect(home.greetingName).toBe("Neel");
    expect(home.unreadPeople.map((i) => i.subject).sort()).toEqual(["friend"]);
    expect(home.pinned.map((i) => i.subject)).toEqual(["starred"]);
    expect(home.awaitingReply.map((i) => i.subject)).toEqual(["waiting"]);
    expect(home.recentReceipts).toHaveLength(1);
    expect(home.snoozedToday).toBe(1);
    expect(home.scheduledCount).toBe(1);
  });

  it("leaves archived threads out of Home's pinned list", () => {
    const store = makeStore();
    const s = seedImap(store);
    const g = seedGmail(store, "g@gmail.com");
    const pin = { seen: true, flagged: true, answered: false, draft: false };
    store.ingestMessages(s.account.id, s.inbox.id, [msg({ uid: 1, messageId: "in@x", subject: "in inbox", flags: pin })]);
    store.ingestMessages(s.account.id, s.archive.id, [msg({ uid: 1, messageId: "arc@x", subject: "archived", flags: pin })]);
    store.ingestMessages(s.account.id, s.sent.id, [msg({ uid: 1, messageId: "sent@x", subject: "sent only", from: [me()], flags: pin })]);
    store.ingestMessages(g.account.id, g.all.id, [
      msg({ uid: 1, gmMsgid: "1", gmThrid: "A", subject: "gmail archived", flags: pin, gmLabels: [] }),
      msg({ uid: 2, gmMsgid: "2", gmThrid: "B", subject: "gmail inbox", flags: pin, gmLabels: ["INBOX"] }),
    ]);

    expect(store.getHomeData().pinned.map((i) => i.subject).sort()).toEqual(["gmail inbox", "in inbox", "sent only"]);
    expect(store.getSidebarData().counts.pinned).toBe(5);
  });

  it("falls back to the email name and handles an empty store", () => {
    const store = makeStore();
    expect(store.getHomeData().greetingName).toBe("");
    const s = seedImap(store, "sam.lee@example.com");
    store.updateAccount(s.account.id, { name: "" });
    expect(store.getHomeData().greetingName).toBe("sam.lee");
  });
});
