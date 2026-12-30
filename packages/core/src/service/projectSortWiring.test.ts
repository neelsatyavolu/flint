import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeStore, msg, person, seedImap } from "../store/testkit";
import { EventBus } from "./events";
import { startProjectSorter } from "./projectSortWiring";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A Japan trip sorted by instructions, over a real store and event bus. Only the model is pretend. */
function setup() {
  const store = makeStore();
  const s = seedImap(store);
  const bus = new EventBus();
  const ingest = (over: Parameters<typeof msg>[0]) => store.ingestMessages(s.account.id, s.inbox.id, [msg(over)])[0]!.threadId;
  const complete = vi.fn(async (_system: string, user: string) => {
    const n = Number(/Sort these (\d+)/.exec(user)![1]);
    return JSON.stringify({ categories: ["Dining"], items: Array.from({ length: n }, (_, i) => ({ id: i + 1, category: "Dining", subcategory: "Kyoto" })) });
  });
  const trip = store.createProject("Japan trip", 1);
  store.setProjectSort(trip.id, "custom", "Dining, by city");
  const { sorter, stop } = startProjectSorter({
    store, bus, now: () => Date.now(),
    engine: { complete, usesOnDevice: async () => false, status: async () => ({ connected: true }) as never },
    getSettings: () => ({ ai: { enabled: true } }) as never,
    thread: async (id) => ({ subject: `Mail ${id}`, messages: [{ fromMe: false, from: person("Shop"), to: [], date: 1, text: "A table for two" }] }),
  });
  /** What moving mail to the project does: the store change, then the event every mail change sends. */
  const file = (id: number) => {
    store.setProject([id], trip.id);
    bus.emit({ type: "mail_changed", accountId: s.account.id, threadIds: [id] });
  };
  const listed = () => store.projectGroups(trip.id);
  return { store, bus, ingest, complete, trip, sorter, stop, file, listed, account: s.account };
}

describe("sorting mail as it joins a project", () => {
  it("sorts a newly filed conversation by itself, and sends only that one", async () => {
    const t = setup();
    const first = t.ingest({ uid: 1, messageId: "a@x", subject: "Kikunoi" });
    t.file(first);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.listed().get(first)).toEqual({ category: "Dining", subcategory: "Kyoto" });

    const second = t.ingest({ uid: 2, messageId: "b@x", subject: "Hanabi", from: [person("Dana")] });
    t.file(second);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.listed().get(second)).toEqual({ category: "Dining", subcategory: "Kyoto" });
    expect(t.complete).toHaveBeenCalledTimes(2);
    expect(t.complete.mock.calls[1]![1]).toContain("Sort these 1 conversations.");
    expect(t.complete.mock.calls[1]![1]).toContain("Dining (Kyoto)");
    t.stop();
  });

  it("asks nothing for a reply in a sorted conversation, which keeps its category", async () => {
    const t = setup();
    const id = t.ingest({ uid: 1, messageId: "a@x", subject: "Kikunoi" });
    t.file(id);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.ingest({ uid: 2, messageId: "b@x", inReplyTo: "a@x", references: ["a@x"], subject: "Re: Kikunoi" })).toBe(id);
    t.bus.emit({ type: "mail_changed", accountId: t.account.id, threadIds: [id] });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(t.listed().get(id)?.category).toBe("Dining");
    t.stop();
  });

  it("tries again by itself after a failure", async () => {
    const t = setup();
    t.complete.mockResolvedValueOnce("sorry");
    const id = t.ingest({ uid: 1, messageId: "a@x", subject: "Kikunoi" });
    t.file(id);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.sorter.state(t.trip.id)).toBe("failed");
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(t.listed().get(id)?.category).toBe("Dining");
    t.stop();
  });
});
