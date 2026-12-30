import { describe, expect, it } from "vitest";
import { parseQuickEvent, type QuickEvent } from "./quickAdd";

// A Wednesday, 10:15.
const ctx = { today: "2026-12-30", nowMinutes: 615, defaultMinutes: 30 };
const cases: [string, Partial<QuickEvent>][] = [
  ["Lunch with Ana tomorrow 12:30 at Tartine", { title: "Lunch with Ana", date: "2026-12-31", minutes: 750, length: 30, location: "Tartine" }],
  ["Team sync every Monday 10am for 1 hour", { title: "Team sync", date: "2027-01-04", minutes: 600, length: 60, rrule: "FREQ=WEEKLY;BYDAY=MO" }],
  ["Dentist Jan 5 3pm", { title: "Dentist", date: "2027-01-05", minutes: 900 }],
  ["Flight to Tokyo March 3 at 11:45pm for 11 hours", { title: "Flight to Tokyo", date: "2027-03-03", minutes: 1425, length: 660 }],
  ["Standup every weekday at 9:15 for 15 min", { title: "Standup", minutes: 555, length: 15, rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" }],
  ["Coffee 3-4pm friday", { title: "Coffee", date: "2027-01-01", minutes: 900, length: 60 }],
  ["Workshop 10-12 tomorrow at 10", { date: "2026-12-31", minutes: 600 }],
  ["Review 11am-1pm next tuesday", { title: "Review", date: "2027-01-05", minutes: 660, length: 120 }],
  ["Japan trip March 3-12", { title: "Japan trip", date: "2027-03-03", days: 10, minutes: null }],
  ["Mom's birthday May 9 every year", { title: "Mom's birthday", date: "2027-05-09", minutes: null, rrule: "FREQ=YEARLY" }],
  ["Call sam@example.com tomorrow at 4", { title: "Call", date: "2026-12-31", minutes: 960, guests: ["sam@example.com"] }],
  ["1:1 with lee@acme.co and kim@acme.co thursday 2pm google meet", { title: "1:1", date: "2026-12-31", minutes: 840, guests: ["lee@acme.co", "kim@acme.co"], meet: true }],
  ["Gym tonight", { title: "Gym", date: "2026-12-30", minutes: 1140 }],
  ["Pick up cake in 2 hours", { title: "Pick up cake", date: "2026-12-30", minutes: 735 }],
  ["Rent due on the 1st of February", { title: "Rent due", date: "2027-02-01", minutes: null }],
  ["Yoga every tue and thu 7am until March 30", { title: "Yoga", date: "2026-12-31", minutes: 420, rrule: "FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20270330T235959Z" }],
  ["Book club every other week 6 times friday 7pm", { title: "Book club", minutes: 1140, rrule: "FREQ=WEEKLY;INTERVAL=2;COUNT=6" }],
  ["Interview 2027-01-08 14:00 alert 10 minutes before", { title: "Interview", date: "2027-01-08", minutes: 840, alerts: [10] }],
  ["Breakfast 8am", { title: "Breakfast", date: "2026-12-31", minutes: 480 }],
  ["Conference all day monday", { title: "Conference", date: "2027-01-04", minutes: null }],
  ["Read chapter 5", { title: "Read chapter 5", date: "2026-12-30", minutes: null, dated: false }],
  ["Dinner at 7 at Chez Panisse on Saturday", { title: "Dinner", date: "2027-01-02", minutes: 1140, location: "Chez Panisse" }],
];

describe("typing an event", () => {
  it.each(cases)("%s", (text, want) => {
    expect(parseQuickEvent(text, ctx)).toMatchObject(want);
  });
  it("takes a place after @, however it is written", () => {
    expect(parseQuickEvent("Coffee with Alex @Blue Bottle", ctx)).toMatchObject({ title: "Coffee with Alex", location: "Blue Bottle", dated: false });
    expect(parseQuickEvent("coffee @blue bottle tomorrow 3pm", ctx)).toMatchObject({ title: "Coffee", location: "blue bottle", date: "2026-12-31", minutes: 900 });
    expect(parseQuickEvent("Dinner at 7 at nopa", ctx)).toMatchObject({ title: "Dinner", location: "nopa", minutes: 1140 });
  });
  it("leaves what a reminder has no field for in its title", () => {
    expect(parseQuickEvent("Email sam@example.com tomorrow 9am", { ...ctx, whenOnly: true })).toMatchObject({ title: "Email sam@example.com", date: "2026-12-31", minutes: 540, guests: [] });
    expect(parseQuickEvent("Pick up the cake at Tartine tomorrow", { ...ctx, whenOnly: true })).toMatchObject({ title: "Pick up the cake at Tartine", location: null });
  });
  it("says which parts the text named", () => {
    expect(parseQuickEvent("Lunch 3pm", ctx).says).toEqual({ day: false, time: true, length: false });
    expect(parseQuickEvent("Lunch tomorrow", ctx).says).toEqual({ day: true, time: false, length: false });
    expect(parseQuickEvent("Sync every monday 10-11am", ctx).says).toEqual({ day: true, time: true, length: true });
    expect(parseQuickEvent("Lunch", ctx).says).toEqual({ day: false, time: false, length: false });
  });
  it("never throws on odd input", () => {
    for (const t of ["", "   ", "@", "at", "every", "99:99", "32/45", "Feb 31", "for", "to 5", "10-", "every every monday monday"]) expect(() => parseQuickEvent(t, ctx)).not.toThrow();
  });
});
