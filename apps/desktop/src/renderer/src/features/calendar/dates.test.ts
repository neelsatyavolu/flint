import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "@flint/core";
import { addMonths, at, daysOf, placeDay, placeRow, range, spanText, weekNumber, weeksOf } from "./dates";

const DAY = "2026-12-30";
const ev = (id: string, a: number, b: number, day = DAY): CalendarEvent => ({ id, allDay: false, start: at(day, a), end: at(day, b), startDate: null, endDate: null }) as CalendarEvent;
const bar = (id: string, startDate: string, endDate: string): CalendarEvent => ({ id, allDay: true, start: 0, end: 0, startDate, endDate }) as CalendarEvent;

describe("calendar days", () => {
  it("knows a month's weeks for either first day", () => {
    expect(weeksOf("2026-12-30", 0)).toEqual(["2026-11-29", "2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27"]);
    expect(weeksOf("2027-02-10", 1)).toEqual(["2027-02-01", "2027-02-08", "2027-02-15", "2027-02-22"]);
  });
  it("steps months without skipping short ones", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
  });
  it("numbers weeks", () => expect([weekNumber("2026-12-30"), weekNumber("2027-01-04")]).toEqual([53, 1]));
  it("ends an event at midnight on its own day", () => {
    expect(daysOf(ev("a", 1380, 1440))).toEqual([DAY, DAY]);
    expect(daysOf(bar("b", DAY, "2027-01-02"))).toEqual([DAY, "2027-01-01"]);
  });
  it("says a time span once", () => expect(spanText(at(DAY, 540), at(DAY, 630)).replace(/\u202f/g, " ")).toBe("9 – 10:30 AM"));
});

describe("placing events", () => {
  it("puts overlapping ones side by side and gives the rest full width", () => {
    const p = placeDay([ev("a", 540, 660), ev("b", 600, 630), ev("c", 640, 700), ev("d", 800, 830)], DAY);
    expect(p.map((x) => [x.event.id, x.column, x.columns])).toEqual([["a", 0, 2], ["b", 1, 2], ["c", 1, 2], ["d", 0, 1]]);
  });
  it("splits an event over midnight", () => {
    const night = ev("n", 1380, 1500);
    expect(placeDay([night], DAY)[0]).toMatchObject({ top: 1380, bottom: 1440 });
    expect(placeDay([night], "2026-12-31")[0]).toMatchObject({ top: 0, bottom: 60 });
  });
  it("stacks bars over a week without overlap", () => {
    const days = range("2026-12-27", 7);
    const lanes = placeRow([ev("t", 540, 600), bar("x", "2026-12-28", "2026-12-31"), bar("y", "2026-12-30", "2027-01-08"), bar("z", "2026-12-31", "2027-01-01")], days);
    expect(lanes.map((l) => [l.event.id, l.from, l.to, l.lane, l.after])).toEqual([["x", 1, 3, 0, false], ["y", 3, 6, 1, true], ["z", 4, 4, 0, false], ["t", 3, 3, 2, false]]);
  });
});
