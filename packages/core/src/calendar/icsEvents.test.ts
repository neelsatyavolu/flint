import { describe, expect, it } from "vitest";
import { fixture } from "./fixtures";
import { editIcs, eventsFromIcs, newIcs, removeFromIcs, type ReadContext } from "./icsEvents";
import type { EventRef } from "./source";
import type { CalendarEvent, CalendarEventInput } from "./types";

const at = (s: string): number => Date.parse(s);
const NOW = at("2026-10-01T00:00:00Z");
const ME = { name: "Neel", address: "me@example.com" };
let n = 0;
const write = { organizer: ME, now: NOW, newUid: () => `uid-${++n}` };
const ctx = (from: string, to: string, over: Partial<ReadContext> = {}): ReadContext => ({ url: "https://dav.example/c/e.ics", etag: '"1"', own: ["me@example.com"], writable: true, from: at(from), to: at(to), now: NOW, ...over });
const read = (ics: string, from: string, to: string) => eventsFromIcs(ics, ctx(from, to));
type Dav = Extract<EventRef, { kind: "caldav" }>;
const asEvent = (e: ReturnType<typeof read>[number]) => e as unknown as CalendarEvent;
const input = (over: Partial<CalendarEventInput> = {}): CalendarEventInput => ({
  calendarId: "c", title: "Team sync", start: at("2026-10-06T17:00:00Z"), end: at("2026-10-06T17:30:00Z"), allDay: false, startDate: null, endDate: null, timeZone: "America/Los_Angeles", location: "Room 4; east",
  description: "Line one\nLine two, with commas", guests: [], rrule: null, alerts: [10], busy: true, meet: false, ...over,
});

describe("reading calendar files", () => {
  it("expands an Outlook series with its skipped and moved days, across the clock change", () => {
    const list = read(fixture("outlook-recurring-exceptions.ics"), "2026-10-30T00:00:00Z", "2026-11-06T00:00:00Z");
    expect(list.map((e) => [new Date(e.start).toISOString(), e.title])).toEqual([
      ["2026-10-30T16:30:00.000Z", "Standup"], ["2026-11-02T17:30:00.000Z", "Standup"], ["2026-11-03T17:30:00.000Z", "Standup"], ["2026-11-04T19:00:00.000Z", "Standup (moved)"], ["2026-11-05T17:30:00.000Z", "Standup"],
    ]);
    expect(list[0]).toMatchObject({ yourResponse: "needs-action", repeats: true, editable: false });
    expect(read(fixture("outlook-recurring-exceptions.ics"), "2026-11-26T00:00:00Z", "2026-11-28T00:00:00Z")).toEqual([]);
    expect(new Set(list.map((e) => e.key)).size).toBe(5);
  });
  it("answers with nothing for text that is no calendar", () => {
    expect(read("hello", "2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z")).toEqual([]);
  });
});

describe("writing calendar files", () => {
  it("makes an event that reads back the same", () => {
    const { ics } = newIcs(input({ guests: [{ address: "ana@x.example", name: "Ana", optional: true }] }), write);
    expect(ics).toContain("BEGIN:VTIMEZONE");
    const [e] = read(ics, "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z");
    expect(e).toMatchObject({ title: "Team sync", start: at("2026-10-06T17:00:00Z"), end: at("2026-10-06T17:30:00Z"), timeZone: "America/Los_Angeles", location: "Room 4; east", description: "Line one\nLine two, with commas", alerts: [10], editable: true, yourResponse: null });
    expect(e!.guests.map((g) => [g.address, g.response, g.optional])).toEqual([["me@example.com", "accepted", false], ["ana@x.example", "needs-action", true]]);
  });
  it("tells no alert from the usual ones", () => {
    const back = (alerts: number[] | null) => read(newIcs(input({ alerts }), write).ics, "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z")[0]!.alerts;
    expect(back(null)).toBeNull();
    expect(back([])).toEqual([]);
    expect(back([60, 5])).toEqual([60, 5]);
    expect(newIcs(input({ alerts: [] }), write).ics).toContain("TRIGGER;VALUE=DATE-TIME:19760401T005545Z");
  });
  it("makes all-day events of several days", () => {
    const { ics } = newIcs(input({ allDay: true, startDate: "2026-12-30", endDate: "2027-01-02" }), write);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261230");
    expect(read(ics, "2026-12-01T00:00:00Z", "2027-02-01T00:00:00Z")[0]).toMatchObject({ allDay: true, startDate: "2026-12-30", endDate: "2027-01-02" });
  });

  const weekly = () => newIcs(input({ rrule: "FREQ=WEEKLY;BYDAY=TU" }), write).ics;
  const pick = (ics: string, day: string) => read(ics, `${day}T00:00:00Z`, `${day}T23:59:00Z`)[0]!;

  it("changes one day of a series and leaves the others", () => {
    const ics = weekly();
    const e = pick(ics, "2026-10-13");
    const next = editIcs(ics, asEvent(e), e.ref as Dav, { title: "Moved", start: at("2026-10-14T18:00:00Z"), end: at("2026-10-14T19:00:00Z") }, "this", write);
    expect(read(next.ics, "2026-10-06T00:00:00Z", "2026-10-21T00:00:00Z").map((x) => [new Date(x.start).toISOString(), x.title])).toEqual([
      ["2026-10-06T17:00:00.000Z", "Team sync"], ["2026-10-14T18:00:00.000Z", "Moved"], ["2026-10-20T17:00:00.000Z", "Team sync"],
    ]);
  });
  it("moves a whole series to another weekday and keeps the clock time after the clocks change", () => {
    const ics = weekly();
    const e = pick(ics, "2026-10-13");
    const next = editIcs(ics, asEvent(e), e.ref as Dav, { start: at("2026-10-14T18:00:00Z"), end: at("2026-10-14T18:30:00Z") }, "all", write);
    expect(read(next.ics, "2026-10-26T00:00:00Z", "2026-11-06T00:00:00Z").map((x) => new Date(x.start).toISOString())).toEqual(["2026-10-28T18:00:00.000Z", "2026-11-04T19:00:00.000Z"]);
  });
  it("keeps skipped and changed days when a series gets an end, a new time or a split", () => {
    const base = weekly();
    const change = (ics: string, day: string, patch: Parameters<typeof editIcs>[3], scope: "this" | "all" | "following") => { const e = pick(ics, day); return editIcs(ics, asEvent(e), e.ref as Dav, patch, scope, write); };
    const renamed = change(base, "2026-10-20", { title: "Offsite" }, "this").ics;
    const ics = removeFromIcs(renamed, pick(renamed, "2026-10-13").ref as Dav, "this", NOW)!;
    const list = (text: string) => read(text, "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z").map((x) => `${new Date(x.start).toISOString().slice(5, 13)} ${x.title}`);
    expect(list(ics)).toEqual(["10-06T17 Team sync", "10-20T17 Offsite", "10-27T17 Team sync"]);
    expect(list(change(ics, "2026-10-06", { rrule: "FREQ=WEEKLY;UNTIL=20261021T000000Z" }, "all").ics)).toEqual(["10-06T17 Team sync", "10-20T17 Offsite"]);
    expect(list(change(ics, "2026-10-06", { rrule: "FREQ=WEEKLY;UNTIL=20261014T000000Z" }, "all").ics)).toEqual(["10-06T17 Team sync"]);
    // The skipped day stays skipped at the new time. The renamed one was never given a time of its own, so it moves too.
    expect(list(change(ics, "2026-10-06", { start: at("2026-10-06T18:00:00Z"), end: at("2026-10-06T18:30:00Z") }, "all").ics)).toEqual(["10-06T18 Team sync", "10-20T18 Offsite", "10-27T18 Team sync"]);
    const late = removeFromIcs(renamed, pick(renamed, "2026-10-27").ref as Dav, "this", NOW)!;
    const halves = change(late, "2026-10-13", { location: "Room 9" }, "following");
    expect(list(halves.ics)).toEqual(["10-06T17 Team sync"]);
    expect(list(halves.split!.ics)).toEqual(["10-13T17 Team sync", "10-20T17 Offsite"]);
    expect(new Set(halves.split!.ics.match(/^UID:.*$/gm))).toHaveProperty("size", 1);
  });
  it("keeps skipped days when a series becomes all day, and shares out added days when it splits", () => {
    const base = weekly();
    const skipped = removeFromIcs(base, pick(base, "2026-10-13").ref as Dav, "this", NOW)!;
    const first = pick(skipped, "2026-10-06");
    const whole = editIcs(skipped, asEvent(first), first.ref as Dav, { allDay: true, startDate: "2026-10-06", endDate: "2026-10-07" }, "all", write).ics;
    const days = (text: string) => read(text, "2026-10-01T00:00:00Z", "2026-10-29T00:00:00Z").map((x) => x.startDate ?? new Date(x.start).toISOString().slice(0, 10));
    expect(days(whole)).toEqual(["2026-10-06", "2026-10-20", "2026-10-27"]);
    const more = base.replace(/(\r?\n)(UID:)/, "$1RDATE:20261008T170000Z$1RDATE:20261022T170000Z$1$2");
    expect(days(more)).toEqual(["2026-10-06", "2026-10-08", "2026-10-13", "2026-10-20", "2026-10-22", "2026-10-27"]);
    const e = pick(more, "2026-10-20");
    expect(days(editIcs(more, asEvent(e), e.ref as Dav, { rrule: null }, "all", write).ics)).toEqual(["2026-10-06"]);
    const halves = editIcs(more, asEvent(e), e.ref as Dav, { title: "New" }, "following", write);
    expect(days(halves.ics)).toEqual(["2026-10-06", "2026-10-08", "2026-10-13"]);
    expect(days(halves.split!.ics)).toEqual(["2026-10-20", "2026-10-22", "2026-10-27"]);
    expect(days(removeFromIcs(more, e.ref as Dav, "following", NOW)!)).toEqual(["2026-10-06", "2026-10-08", "2026-10-13"]);
  });
  it("leaves other weekdays alone when one of them moves", () => {
    const ics = newIcs(input({ start: at("2026-10-05T17:00:00Z"), end: at("2026-10-05T17:30:00Z"), rrule: "FREQ=WEEKLY;BYDAY=MO,WE" }), write).ics;
    const skipped = removeFromIcs(ics, pick(ics, "2026-10-14").ref as Dav, "this", NOW)!;
    const e = pick(skipped, "2026-10-05");
    const next = editIcs(skipped, asEvent(e), e.ref as Dav, { start: at("2026-10-06T18:00:00Z"), end: at("2026-10-06T18:30:00Z") }, "all", write).ics;
    expect(read(next, "2026-10-01T00:00:00Z", "2026-10-22T00:00:00Z").map((x) => new Date(x.start).toISOString().slice(5, 13))).toEqual(["10-06T18", "10-07T18", "10-13T18", "10-20T18", "10-21T18"]);
  });
  it("changes the edited day too when it was already different from its series", () => {
    const ics = weekly();
    const plain = pick(ics, "2026-10-13");
    const moved = editIcs(ics, asEvent(plain), plain.ref as Dav, { title: "Offsite", start: at("2026-10-13T20:00:00Z"), end: at("2026-10-13T21:00:00Z") }, "this", write).ics;
    const list = (text: string) => read(text, "2026-10-12T00:00:00Z", "2026-10-21T00:00:00Z").map((x) => `${new Date(x.start).toISOString().slice(5, 13)} ${x.title}`);
    const e = pick(moved, "2026-10-13");
    const renamed = editIcs(moved, asEvent(e), e.ref as Dav, { title: "New" }, "following", write);
    expect(list(renamed.split!.ics)).toEqual(["10-13T20 New", "10-20T17 New"]);
    const later = editIcs(moved, asEvent(e), e.ref as Dav, { start: at("2026-10-13T22:00:00Z"), end: at("2026-10-13T23:00:00Z") }, "following", write);
    expect(list(later.split!.ics)).toEqual(["10-13T22 Offsite", "10-20T22 Team sync"]);
  });
  it("splits a series for this and the following ones", () => {
    const ics = weekly();
    const e = pick(ics, "2026-10-20");
    const next = editIcs(ics, asEvent(e), e.ref as Dav, { title: "New name" }, "following", write);
    expect(read(next.ics, "2026-10-01T00:00:00Z", "2026-12-01T00:00:00Z").map((x) => new Date(x.start).toISOString().slice(0, 10))).toEqual(["2026-10-06", "2026-10-13"]);
    const after = read(next.split!.ics, "2026-10-01T00:00:00Z", "2026-11-05T00:00:00Z");
    expect(after.map((x) => new Date(x.start).toISOString())).toEqual(["2026-10-20T17:00:00.000Z", "2026-10-27T17:00:00.000Z", "2026-11-03T18:00:00.000Z"]);
    expect(after[0]!.title).toBe("New name");
  });
  it("deletes one day, the rest, or the file", () => {
    const ics = weekly();
    const e = pick(ics, "2026-10-13");
    const days = (text: string) => read(text, "2026-10-01T00:00:00Z", "2026-10-29T00:00:00Z").map((x) => new Date(x.start).toISOString().slice(8, 10));
    expect(days(removeFromIcs(ics, e.ref as Dav, "this", NOW)!)).toEqual(["06", "20", "27"]);
    expect(days(removeFromIcs(ics, e.ref as Dav, "following", NOW)!)).toEqual(["06"]);
    expect(removeFromIcs(ics, e.ref as Dav, "all", NOW)).toBeNull();
    expect(removeFromIcs(ics, pick(ics, "2026-10-06").ref as Dav, "following", NOW)).toBeNull();
  });
  it("keeps the answers people gave when the guest list changes", () => {
    const { ics } = newIcs(input({ guests: [{ address: "ana@x.example", name: "Ana", optional: false }] }), write);
    const said = ics.replace(/PARTSTAT=NEEDS-ACTION/, "PARTSTAT=ACCEPTED");
    const [e] = read(said, "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z");
    const next = editIcs(said, asEvent(e!), e!.ref as Dav, { guests: [{ address: "ana@x.example", name: "Ana", optional: false }, { address: "bo@x.example", name: "Bo", optional: false }] }, "this", write);
    expect(read(next.ics, "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z")[0]!.guests.map((g) => [g.address, g.response])).toEqual([["me@example.com", "accepted"], ["ana@x.example", "accepted"], ["bo@x.example", "needs-action"]]);
  });
});
