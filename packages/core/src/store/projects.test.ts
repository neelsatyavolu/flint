import { describe, expect, it } from "vitest";
import { makeStore, me, msg, person, seedGmail, seedImap, T0 } from "./testkit";

const seen = { seen: true, flagged: false, answered: false, draft: false };
const NOW = T0 + 10_000_000;

function setup() {
  const store = makeStore();
  const s = seedImap(store);
  const ingest = (over: Parameters<typeof msg>[0], folder = s.inbox) => store.ingestMessages(s.account.id, folder.id, [msg(over)])[0]!.threadId;
  const flight = ingest({ uid: 1, messageId: "flight@x", subject: "Your flight", flags: seen });
  const other = ingest({ uid: 2, messageId: "other@x", subject: "Lunch", from: [person("Dana")], flags: seen });
  const trip = store.createProject("Japan trip", NOW);
  const inbox = () => store.listThreads({ view: "inbox" }, NOW).items.map((i) => i.id);
  const inProject = () => store.listThreads({ view: "project", projectId: trip.id }, NOW).items.map((i) => i.id);
  return { store, s, ingest, flight, other, trip, inbox, inProject };
}

describe("projects", () => {
  it("creates, lists by name, renames, and refuses empty or duplicate names", () => {
    const { store, trip } = setup();
    store.createProject("  Apartment ", NOW);
    expect(store.listProjects().map((p) => p.name)).toEqual(["Apartment", "Japan trip"]);
    expect(() => store.createProject("japan TRIP", NOW)).toThrow(/already/);
    expect(() => store.createProject("   ", NOW)).toThrow(/name/);
    store.renameProject(trip.id, "Japan Trip 2027");
    expect(store.listProjects()[1]!.name).toBe("Japan Trip 2027");
    expect(() => store.renameProject(trip.id, "apartment")).toThrow(/already/);
    expect(() => store.renameProject(999, "x")).toThrow(/no longer exists/);
  });

  it("moves a read conversation out of the inbox and into the project", () => {
    const { store, flight, other, trip, inbox, inProject } = setup();
    expect(store.setProject([flight], trip.id).locations).toEqual([]);
    expect(inbox()).toEqual([other]);
    expect(inProject()).toEqual([flight]);
  });

  it("keeps an unread conversation in the inbox until it is read", () => {
    const { store, ingest, trip, inbox, inProject } = setup();
    const hotel = ingest({ uid: 3, subject: "Hotel booking", from: [person("Hotel")] });
    store.setProject([hotel], trip.id);
    expect(inbox()).toContain(hotel);
    expect(inProject()).toEqual([hotel]);
    store.markRead([hotel], true);
    expect(inbox()).not.toContain(hotel);
    expect(inProject()).toEqual([hotel]);
  });

  it("brings the conversation back when a new message arrives, with the whole thread and the badge", () => {
    const { store, ingest, flight, trip, inbox, inProject } = setup();
    store.setProject([flight], trip.id);
    expect(ingest({ uid: 4, messageId: "gate@x", references: ["flight@x"], inReplyTo: "flight@x", subject: "Re: Your flight" })).toBe(flight);
    expect(inbox()).toContain(flight);
    expect(inProject()).toEqual([flight]);
    expect(store.listThreads({ view: "inbox" }, NOW).items.find((i) => i.id === flight)).toMatchObject({ messageCount: 2, unreadCount: 1 });
    expect(store.getSidebarData(NOW).counts.inbox).toBe(1);
    expect(store.getSidebarData(NOW).projects).toEqual([{ id: trip.id, name: "Japan trip", unread: 1, sort: "off", instructions: "", categories: [] }]);
    store.markRead([flight], true);
    expect(inbox()).not.toContain(flight);
    expect(store.getSidebarData(NOW).projects[0]!.unread).toBe(0);
  });

  it("stays out of the inbox after the user's own reply", () => {
    const { store, s, ingest, flight, trip, inbox, inProject } = setup();
    store.setProject([flight], trip.id);
    ingest({ uid: 9, messageId: "mine@x", references: ["flight@x"], inReplyTo: "flight@x", subject: "Re: Your flight", from: [me()], to: [person("Carla")], flags: seen }, s.sent);
    expect(inbox()).not.toContain(flight);
    expect(inProject()).toEqual([flight]);
  });

  it("ignores unread mail outside the inbox when deciding what comes back", () => {
    const { store, s, ingest, flight, trip, inbox } = setup();
    store.setProject([flight], trip.id);
    ingest({ uid: 5, references: ["flight@x"], inReplyTo: "flight@x", subject: "Re: Your flight" }, s.trash);
    expect(inbox()).not.toContain(flight);
  });

  it("still lists archived mail, but not trash or spam", () => {
    const { store, flight, other, trip, inProject } = setup();
    store.setProject([flight, other], trip.id);
    store.moveThreads([flight], { kind: "archive" });
    expect(inProject().sort()).toEqual([flight, other].sort());
    store.moveThreads([flight], { kind: "trash" });
    expect(inProject()).toEqual([other]);
  });

  it("mixes accounts, including ones hidden from the unified inbox", () => {
    const { store, flight, trip, inProject } = setup();
    const g = seedGmail(store);
    const id = store.ingestMessages(g.account.id, g.all.id, [msg({ uid: 1, subject: "Rail pass", gmLabels: ["INBOX"], flags: seen })])[0]!.threadId;
    store.setProject([flight, id], trip.id);
    store.updateAccount(g.account.id, { showInUnified: false });
    expect(inProject().sort()).toEqual([flight, id].sort());
  });

  it("moving to the inbox takes the conversation out of its project; undo puts it back", () => {
    const { store, flight, trip, inbox, inProject } = setup();
    store.setProject([flight], trip.id);
    const { snapshot } = store.moveThreads([flight], { kind: "inbox" });
    expect(inbox()).toContain(flight);
    expect(inProject()).toEqual([]);
    store.restoreSnapshot(snapshot);
    expect(inbox()).not.toContain(flight);
    expect(inProject()).toEqual([flight]);
  });

  it("removing from a project, deleting a project, and undoing into a deleted one", () => {
    const { store, flight, other, trip, inbox } = setup();
    store.setProject([flight, other], trip.id);
    const { snapshot } = store.setProject([flight], null);
    expect(inbox()).toEqual([flight]);
    expect(store.deleteProject(trip.id)).toEqual([other]);
    expect(inbox().sort()).toEqual([flight, other].sort());
    expect(store.listProjects()).toEqual([]);
    expect(store.restoreSnapshot(snapshot)).toEqual([flight]);
    expect(inbox()).toContain(flight);
    expect(() => store.setProject([flight], trip.id)).toThrow(/no longer exists/);
  });

  it("undo never lands in a new project created after the old one was deleted", () => {
    const { store, flight, trip } = setup();
    store.setProject([flight], trip.id);
    const { snapshot } = store.setProject([flight], null);
    store.deleteProject(trip.id);
    const next = store.createProject("Lisbon", NOW);
    store.restoreSnapshot(snapshot);
    expect(store.listThreads({ view: "project", projectId: next.id }, NOW).items).toEqual([]);
  });

  it("moving to the inbox folder by id also takes the conversation out of its project", () => {
    const { store, s, flight, trip, inbox } = setup();
    store.setProject([flight], trip.id);
    store.moveThreads([flight], { kind: "folder", folderId: s.inbox.id });
    expect(inbox()).toContain(flight);
  });

  it("keeps the project when a late message merges two threads", () => {
    const { store, ingest, trip, inProject } = setup();
    const a = ingest({ uid: 20, messageId: "a@m", subject: "Alpha", from: [person("Ann")], flags: seen });
    const b = ingest({ uid: 21, messageId: "b@m", subject: "Beta", from: [person("Bob")], flags: seen });
    store.setProject([b], trip.id);
    const merged = ingest({ uid: 22, messageId: "c@m", references: ["a@m", "b@m"], subject: "Gamma", flags: seen });
    expect(merged).toBe(a);
    expect(inProject()).toEqual([a]);
  });

  it("keeps groups per project, drops them when the sorting changes, and ignores an answer that came too late", () => {
    const { store, flight, other, trip } = setup();
    store.setProject([flight, other], trip.id);
    store.setProjectSort(trip.id, "custom", "By kind");
    const before = store.sortableProjects()[0]!;
    expect(store.unsortedThreads(trip.id).sort()).toEqual([flight, other].sort());
    const flights = { category: "Flights", subcategory: null };
    expect(store.saveProjectGroups(before, ["Flights", "Other"], new Map([[flight, flights]]))).toEqual([flight]);
    expect(store.projectGroups(trip.id)).toEqual(new Map([[flight, flights]]));
    expect(store.unsortedThreads(trip.id)).toEqual([other]);
    expect(store.sortableProjects()[0]).toMatchObject({ categories: ["Flights", "Other"], groups: [flights] });

    store.setProjectSort(trip.id, "custom", "By city");
    expect(store.projectGroups(trip.id).size).toBe(0);
    expect(store.saveProjectGroups(before, ["Flights"], new Map([[flight, flights]]))).toEqual([]);

    const move = store.createProject("Move", NOW);
    store.saveProjectGroups(store.sortableProjects()[0]!, ["Kyoto"], new Map([[flight, { category: "Kyoto", subcategory: null }]]));
    store.setProjectSort(move.id, "smart", "");
    store.setProject([flight], move.id);
    expect(store.unsortedThreads(move.id)).toEqual([flight]);
    store.deleteProject(trip.id);
    expect(store.unsortedThreads(move.id)).toEqual([flight]);
  });

  /** A sorted trip: two conversations under Dining, as the sorter left them. */
  function sorted() {
    const t = setup();
    t.store.setProject([t.flight, t.other], t.trip.id);
    t.store.setProjectSort(t.trip.id, "custom", "By kind");
    const dining = { category: "Dining", subcategory: null };
    const save = (groups: Map<number, { category: string; subcategory: string | null }>) => t.store.saveProjectGroups(t.store.sortableProjects()[0]!, ["Dining", "Activities", "Other"], groups);
    save(new Map([[t.flight, dining], [t.other, dining]]));
    return { ...t, save, project: () => t.store.sortableProjects()[0]!, group: (id: number) => t.store.projectGroups(t.trip.id).get(id) };
  }

  it("keeps a category made after the move that is undone, and forgets mail that left the project", () => {
    const { store, trip, flight, other, project } = sorted();
    const first = store.moveToCategory(trip.id, [flight], { category: "Flights", subcategory: null });
    store.moveToCategory(trip.id, [other], { category: "Hotels", subcategory: null });
    store.restoreSort(first);
    expect(project().categories).toEqual(["Dining", "Activities", "Hotels", "Other"]);
    expect(project().placed).toHaveLength(1);
    store.setProject([other], null);
    expect(project().placed).toEqual([]);
    expect(project().groups).toEqual([{ category: "Dining", subcategory: null }]);
  });

  it("moves a conversation to a category or a new one, and the sorter leaves it there", () => {
    const { store, trip, flight, other, save, project, group } = sorted();
    const before = store.moveToCategory(trip.id, [flight], { category: "dining", subcategory: " Kyoto " });
    expect(group(flight)).toEqual({ category: "Dining", subcategory: "Kyoto" });
    save(new Map([[flight, { category: "Other", subcategory: null }]]));
    store.setProjectSort(trip.id, "custom", "By kind");
    expect(group(flight)).toEqual({ category: "Dining", subcategory: "Kyoto" });
    expect(store.unsortedThreads(trip.id)).toEqual([other]);
    expect(project().placed).toEqual([{ subject: "Your flight", category: "Dining", subcategory: "Kyoto" }]);

    store.moveToCategory(trip.id, [other], { category: "Tickets", subcategory: null });
    expect(project().categories).toEqual(["Dining", "Tickets", "Other"]);
    expect(store.restoreSnapshot({ version: 1, threads: [], projectSort: before })).toEqual([flight]);
    expect(group(flight)).toEqual({ category: "Dining", subcategory: null });
    expect(project().placed).toHaveLength(1);
  });

  it("refuses to file mail from elsewhere, without a name, or in a project that is not sorted", () => {
    const { store, s, ingest, trip, flight } = sorted();
    void s;
    const outside = ingest({ uid: 9, messageId: "o@x", subject: "Outside", flags: seen });
    expect(() => store.moveToCategory(trip.id, [outside], { category: "Dining", subcategory: null })).toThrow(/not in this project/);
    expect(() => store.moveToCategory(trip.id, [flight], { category: "  ", subcategory: null })).toThrow(/name/);
    store.setProjectSort(trip.id, "off", "");
    expect(() => store.moveToCategory(trip.id, [flight], { category: "Dining", subcategory: null })).toThrow(/isn't sorted/);
  });

  it("renames a category in place, joins two when the name is taken, and undoes both", () => {
    const { store, trip, flight, other, project, group } = sorted();
    store.moveToCategory(trip.id, [flight], { category: "Dining", subcategory: "Kyoto" });
    const undo = store.renameCategory(trip.id, { category: "Dining", subcategory: null }, "Food");
    expect(project().categories).toEqual(["Food", "Activities", "Other"]);
    expect([group(flight), group(other)]).toEqual([{ category: "Food", subcategory: "Kyoto" }, { category: "Food", subcategory: null }]);
    store.renameCategory(trip.id, { category: "Food", subcategory: "Kyoto" }, "Kansai");
    expect(group(flight)).toEqual({ category: "Food", subcategory: "Kansai" });
    expect(() => store.renameCategory(trip.id, { category: "Other", subcategory: null }, "Misc")).toThrow(/can't be renamed/);

    store.restoreSnapshot({ version: 1, threads: [], projectSort: undo });
    expect(project().categories).toEqual(["Dining", "Activities", "Other"]);
    expect(project().renames).toEqual([]);
    store.moveToCategory(trip.id, [other], { category: "Activities", subcategory: null });
    store.renameCategory(trip.id, { category: "Activities", subcategory: null }, "dining");
    expect(project().categories).toEqual(["Dining", "Other"]);
    expect(group(other)).toEqual({ category: "Dining", subcategory: null });
  });
});

describe("project mail that moves", () => {
  it("stays in the project when archived here, and leaves it for Trash", () => {
    const { store, flight, trip, inProject } = setup();
    store.setProject([flight], trip.id);
    store.moveThreads([flight], { kind: "archive" });
    expect(inProject()).toEqual([flight]);
    store.moveThreads([flight], { kind: "trash" });
    expect(inProject()).toEqual([]);
  });

  it("stays in the project, and its category, when another app archives it", () => {
    const { store, s, ingest, flight, trip, inProject } = setup();
    store.setProject([flight], trip.id);
    store.setProjectSort(trip.id, "custom", "Flights or other");
    store.moveToCategory(trip.id, [flight], { category: "Flights", subcategory: null });
    // The inbox loses it before the archive is read, so the conversation comes back as a new one.
    store.removeUids(s.inbox.id, [1]);
    expect(inProject()).toEqual([]);
    const back = ingest({ uid: 50, messageId: "flight@x", subject: "Your flight", flags: seen }, s.archive);
    expect(inProject()).toEqual([back]);
    expect(store.projectGroups(trip.id).get(back)).toEqual({ category: "Flights", subcategory: null });
  });

  it("does not come back to the project when another app puts it in Trash", () => {
    const { store, s, ingest, flight, trip, inProject } = setup();
    store.setProject([flight], trip.id);
    store.removeUids(s.inbox.id, [1]);
    ingest({ uid: 50, messageId: "flight@x", subject: "Your flight", flags: seen }, s.trash);
    expect(inProject()).toEqual([]);
  });

  it("forgets the project when it is deleted in between", () => {
    const { store, s, ingest, flight, trip } = setup();
    store.setProject([flight], trip.id);
    store.removeUids(s.inbox.id, [1]);
    store.deleteProject(trip.id);
    const back = ingest({ uid: 50, messageId: "flight@x", subject: "Your flight", flags: seen }, s.archive);
    expect(store.listThreads({ view: "archive" }, NOW).items.map((i) => i.id)).toEqual([back]);
  });
});
