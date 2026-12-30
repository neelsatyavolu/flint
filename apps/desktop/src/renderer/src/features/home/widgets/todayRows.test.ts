import { describe, expect, it } from "vitest";
import type { CalendarEvent, ScheduledSend, ThreadListItem } from "@flint/core";
import { todayRows } from "./todayRows";

const at = (d: number, h: number, min = 0) => new Date(2026, 9, d, h, min).getTime();
const NOW = at(25, 10);

function thread(id: number, snoozedUntil: number | null, subject = `Thread ${id}`): ThreadListItem {
  return {
    id, accountId: "a1", subject, snippet: "", participants: [], lastDate: NOW, messageCount: 1, unreadCount: 0, hasAttachments: false,
    pinned: false, muted: false, snoozedUntil, category: "people", hasDraft: false, receipt: null,
  };
}

function send(id: number, sendAt: number, status: ScheduledSend["status"] = "pending"): ScheduledSend {
  return { id, draftId: id, subject: `Send ${id}`, to: [{ name: "Carla Ruiz", address: "carla@example.com" }], sendAt, status, error: null, requestedBy: "user" };
}

describe("todayRows", () => {
  it("lists returns and sends due today in time order", () => {
    const rows = todayRows([thread(1, at(25, 15)), thread(2, at(25, 11, 30))], [send(9, at(25, 17, 30))], NOW);
    expect(rows.map((r) => r.key)).toEqual(["t2", "t1", "s9"]);
    expect(rows[2]).toMatchObject({ kind: "sends", subject: "Send 9", to: "Carla Ruiz" });
  });

  it("leaves out tomorrow, approval-held and finished sends", () => {
    const rows = todayRows(
      [thread(1, at(26, 8)), thread(2, null)],
      [send(1, at(26, 9)), send(2, at(25, 12), "awaiting_approval"), send(3, at(25, 12), "failed"), send(4, at(25, 23, 59))],
      NOW,
    );
    expect(rows.map((r) => r.key)).toEqual(["s4"]);
  });

  it("adds what is left on the calendar, all-day events first", () => {
    const event = (id: string, start: number, end: number, over: Partial<CalendarEvent> = {}) => ({ id, title: id, start, end, allDay: false, startDate: null, endDate: null, location: null, conference: null, status: "confirmed", yourResponse: null, ...over }) as CalendarEvent;
    const rows = todayRows([thread(1, at(25, 12))], [], NOW, [
      event("over", at(25, 8), at(25, 9)), event("now", at(25, 9, 30), at(25, 10, 30)), event("later", at(25, 14), at(25, 15), { location: "Room 4" }), event("no", at(25, 14), at(25, 15), { yourResponse: "declined" }),
      event("tomorrow", at(26, 9), at(26, 10)), event("birthday", at(25, 0), at(26, 0), { allDay: true, startDate: "2026-10-25", endDate: "2026-10-26" }),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["ebirthday", "enow", "t1", "elater"]);
    expect(rows.at(-1)).toMatchObject({ place: "Room 4" });
  });

  it("is empty with nothing due", () => expect(todayRows([], [], NOW)).toEqual([]));
});
