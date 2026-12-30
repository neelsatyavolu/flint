import { describe, expect, it } from "vitest";
import type { CalendarInfo } from "@flint/core";
import type { EventDraft } from "./calendarStore";
import { at } from "./dates";
import { readLine, readTime, withHand, type When } from "./quick";

const NOW = at("2026-12-30", 615);
const calendars = [{ id: "home", name: "Home" }, { id: "work", name: "Work & travel" }] as CalendarInfo[];
const draft = (p: Partial<EventDraft> = {}): EventDraft => ({
  id: null, original: null, chosen: false, invite: true, listId: null, calendarId: "home", title: "", start: at("2026-12-30", 630), end: at("2026-12-30", 660), allDay: false, startDate: null, endDate: null, timeZone: "UTC", location: "", description: "", guests: [], rrule: null, alerts: null, busy: true, meet: false, ...p,
});
const read = (text: string, p?: Partial<EventDraft>) => readLine(text, draft(p), calendars, false, NOW);

describe("a typed line", () => {
  it("fills in the day, time, place and calendar", () => {
    expect(read("Coffee with Alex tomorrow 3pm @Blue Bottle /work").typed).toMatchObject({ title: "Coffee with Alex", start: at("2026-12-31", 900), end: at("2026-12-31", 930), location: "Blue Bottle", calendarId: "work" });
  });
  it("leaves what it does not name", () => {
    const { typed, dated } = read("Coffee with Alex");
    expect(typed).toEqual({ title: "Coffee with Alex" });
    expect(dated).toBe(false);
    expect(read("Fix the 1/2 /nothing").typed.calendarId).toBeUndefined();
  });
  it("keeps a day or hour that was picked first", () => {
    const picked = { chosen: true, start: at("2027-01-06", 840), end: at("2027-01-06", 900) };
    expect(read("Lunch 1pm", picked).typed).toMatchObject({ start: at("2027-01-06", 780), end: at("2027-01-06", 840) });
    expect(read("Lunch friday", picked).typed).toMatchObject({ allDay: false, start: at("2027-01-01", 840), end: at("2027-01-01", 900) });
    expect(read("Trip all day", picked).typed).toMatchObject({ allDay: true, startDate: "2027-01-06", endDate: "2027-01-07" });
    expect(read("Call for 45 min", picked).typed).toMatchObject({ start: picked.start, end: picked.start + 45 * 60_000 });
  });
  it("makes a day without a time an all-day event", () => {
    expect(read("Japan trip March 3-12").typed).toMatchObject({ allDay: true, startDate: "2027-03-03", endDate: "2027-03-13" });
  });
  it("gives a length without a time an hour of its own", () => {
    expect(read("Call tomorrow for 45 min").typed).toMatchObject({ allDay: false, start: at("2026-12-31", 630), end: at("2026-12-31", 675) });
  });
  it("lets a day picked by hand meet a time from the line, and the other way round", () => {
    const line = read("Lunch 3pm").typed as When;
    expect(withHand(line, { day: "2027-01-08" })).toMatchObject({ start: at("2027-01-08", 900), end: at("2027-01-08", 930) });
    expect(withHand(read("Lunch friday 3pm").typed as When, { time: { minutes: 600, length: 60 } })).toMatchObject({ start: at("2027-01-01", 600), end: at("2027-01-01", 660) });
    expect(withHand(line, { time: "none" })).toMatchObject({ allDay: true, startDate: "2026-12-30", endDate: "2026-12-31" });
  });
  it("reads a time typed on its own", () => {
    expect(readTime("3:15pm", 30)).toEqual({ minutes: 915, length: 30 });
    expect(readTime("3-4:30", 30)).toEqual({ minutes: 900, length: 90 });
    expect(readTime("soon", 30)).toBeNull();
  });
});
