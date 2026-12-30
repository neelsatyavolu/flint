import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "./types";
import { alertsFor, currentEvent, meetingToJoin, menuBarText, until } from "./menuBar";

const NOW = new Date(2026, 11, 30, 10, 0).getTime();
const MIN = 60_000;
const ev = (id: string, from: number, to: number, over: Partial<CalendarEvent> = {}): CalendarEvent => ({ id, title: id, start: NOW + from * MIN, end: NOW + to * MIN, allDay: false, status: "confirmed", yourResponse: null, conference: null, guests: [], alerts: null, ...over }) as CalendarEvent;
const call = { url: "https://meet.example/a" } as CalendarEvent["conference"];

describe("menu bar", () => {
  it("names what is on, then what is about to start", () => {
    const list = [ev("on", -30, 30), ev("next", 25, 60)];
    expect(currentEvent(list, NOW)?.id).toBe("on");
    expect(currentEvent(list, NOW + 16 * MIN)?.id).toBe("next");
    expect(currentEvent([ev("off", -5, 20, { yourResponse: "declined" }), ev("day", 0, 60, { allDay: true })], NOW)).toBeNull();
  });
  it("writes the items in order and leaves out empty ones", () => {
    const s = { menuBarItems: ["event", "countdown", "left", "week"] as const, zones: [] };
    expect(menuBarText([ev("Standup", 12, 27), ev("Later", 200, 230)], { ...s, menuBarItems: [...s.menuBarItems] }, NOW)).toBe("Standup  in 12 min  2 left  W53");
    expect(menuBarText([], { ...s, menuBarItems: [...s.menuBarItems] }, NOW)).toBe("W53");
  });
  it("counts down in hours and to the end", () => {
    expect(until(ev("a", 95, 120), NOW)).toBe("in 1 h 35 min");
    expect(until(ev("a", -10, 20), NOW)).toBe("20 min left");
  });
  it("joins the call that is starting, not one ending", () => {
    expect(meetingToJoin([ev("old", -50, 10, { conference: call }), ev("new", 5, 30, { conference: call }), ev("nocall", 1, 30)], NOW)?.id).toBe("new");
    expect(meetingToJoin([ev("later", 90, 120, { conference: call })], NOW)?.id).toBe("later");
  });
});

describe("alerts", () => {
  const s = { alertStyle: "notification" as const, alertMinutes: [5], alertMeetingsOnly: false };
  it("uses the event's own alerts, then the usual one", () => {
    expect(alertsFor([ev("a", 30, 60), ev("b", 60, 90, { alerts: [10, 0] }), ev("c", 40, 50, { alerts: [] })], s, NOW).map((a) => [a.event.id, (a.at - NOW) / MIN])).toEqual([["a", 25], ["b", 50], ["b", 60]]);
  });
  it("alerts once for each usual time, and for an all-day event only when it has its own", () => {
    const all = { ...s, alertMinutes: [30, 5, 5] };
    expect(alertsFor([ev("a", 60, 90), ev("day", 60, 1500, { allDay: true }), ev("trip", 60, 1500, { allDay: true, alerts: [15] })], all, NOW).map((a) => [a.event.id, (a.at - NOW) / MIN])).toEqual([["a", 30], ["trip", 45], ["a", 55]]);
    expect(alertsFor([ev("a", 60, 90)], { ...s, alertMinutes: [] }, NOW)).toEqual([]);
  });
  it("keeps to meetings when asked, and skips old, declined and unanswered ones", () => {
    const only = { ...s, alertMeetingsOnly: true };
    expect(alertsFor([ev("alone", 30, 60), ev("call", 30, 60, { conference: call }), ev("no", 30, 60, { yourResponse: "declined" }), ev("ask", 30, 60, { yourResponse: "needs-action", conference: call }), ev("missed", -20, 30, { conference: call })], only, NOW).map((a) => a.event.id)).toEqual(["call"]);
    expect(alertsFor([ev("a", 30, 60)], { ...s, alertStyle: "off" }, NOW)).toEqual([]);
  });
});
