import { describe, expect, it } from "vitest";
import { googleSource } from "./googleEvents";
import type { CalendarEvent } from "./types";

type Call = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> | null; ifMatch: string | undefined };
const at = (s: string): number => Date.parse(s);

function rig(answer: (c: Call) => unknown) {
  const calls: Call[] = [];
  let limited = false;
  const source = googleSource({
    id: "g", name: "me@example.com", token: async () => "tok", onLimited: () => { limited = true; },
    fetch: async (url, init) => {
      const u = new URL(url);
      const call: Call = { method: init?.method ?? "GET", path: decodeURIComponent(u.pathname.replace("/calendar/v3", "")), query: u.searchParams, body: init?.body ? JSON.parse(init.body) as Record<string, unknown> : null, ifMatch: init?.headers?.["if-match"] };
      calls.push(call);
      const out = answer(call);
      const status = typeof out === "number" ? out : 200;
      return { ok: status < 400, status, json: async () => (status === 403 ? { error: { message: "Request had insufficient authentication scopes.", errors: [{ reason: "insufficientPermissions" }] } } : out ?? {}) };
    },
  });
  return { source, calls, limited: () => limited };
}
const series = {
  id: "s1", iCalUID: "s1@google.com", etag: '"e1"', summary: "Standup", status: "confirmed", start: { dateTime: "2026-10-06T10:00:00-07:00", timeZone: "America/Los_Angeles" }, end: { dateTime: "2026-10-06T10:30:00-07:00", timeZone: "America/Los_Angeles" },
  recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU"], organizer: { email: "me@example.com", self: true }, attendees: [{ email: "me@example.com", self: true, organizer: true, responseStatus: "accepted" }, { email: "ana@x.example", responseStatus: "accepted" }, { email: "room@x.example", resource: true }],
};
const occurrence = { ...series, id: "s1_20261020T170000Z", recurringEventId: "s1", recurrence: undefined, start: { dateTime: "2026-10-20T10:00:00-07:00", timeZone: "America/Los_Angeles" }, end: { dateTime: "2026-10-20T10:30:00-07:00", timeZone: "America/Los_Angeles" }, originalStartTime: { dateTime: "2026-10-20T10:00:00-07:00" } };
const server = (c: Call): unknown => {
  if (c.path.endsWith("/calendarList")) return { items: [{ id: "fam@group.calendar.google.com", summary: "Family", backgroundColor: "#0b8043", accessRole: "reader" }, { id: "me@example.com", summary: "me@example.com", primary: true, accessRole: "owner", backgroundColor: "#4285f4" }] };
  if (c.method === "GET" && c.path.endsWith("/events")) return { items: c.query.get("singleEvents") === "true" ? [occurrence, { id: "w", eventType: "workingLocation", start: { date: "2026-10-20" }, end: { date: "2026-10-21" } }] : [series] };
  if (c.method === "GET") return c.path.endsWith("/s1") ? series : occurrence;
  return {};
};
const read = async (r: ReturnType<typeof rig>) => (await r.source.events("primary", at("2026-10-01"), at("2026-11-01")))[0]!;

describe("Google Calendar", () => {
  it("lists calendars, the main one first", async () => {
    const r = rig(server);
    expect((await r.source.calendars()).map((c) => [c.key, c.name, c.writable, c.isPrimary])).toEqual([["primary", "me@example.com", true, true], ["fam@group.calendar.google.com", "Family", false, false]]);
  });
  it("works with the main calendar alone when the list is not allowed", async () => {
    const r = rig((c) => (c.path.endsWith("/calendarList") ? 403 : {}));
    expect((await r.source.calendars()).map((c) => c.key)).toEqual(["primary"]);
    expect(r.limited()).toBe(true);
  });
  it("reads occurrences with their rule, without rooms and working locations", async () => {
    const e = await read(rig(server));
    expect(e).toMatchObject({ title: "Standup", rrule: "FREQ=WEEKLY;BYDAY=TU", repeats: true, editable: true, yourResponse: null, timeZone: "America/Los_Angeles" });
    expect(e.guests.map((g) => g.address)).toEqual(["me@example.com", "ana@x.example"]);
  });
  it("emails guests about a new event only when asked, and adds a Meet link", async () => {
    const r = rig(server);
    await r.source.create("primary", { calendarId: "c", title: "Plan", start: at("2026-10-21T17:00:00Z"), end: at("2026-10-21T18:00:00Z"), allDay: false, startDate: null, endDate: null, timeZone: "America/Los_Angeles", location: "", description: "", guests: [{ address: "bo@x.example", name: "Bo", optional: false }], rrule: "FREQ=DAILY;COUNT=3", alerts: null, busy: true, meet: true }, false);
    const [c] = r.calls;
    expect([c!.method, c!.query.get("sendUpdates"), c!.query.get("conferenceDataVersion")]).toEqual(["POST", "none", "1"]);
    expect(c!.body).toMatchObject({ summary: "Plan", recurrence: ["RRULE:FREQ=DAILY;COUNT=3"], attendees: [{ email: "bo@x.example" }], conferenceData: { createRequest: { conferenceSolutionKey: { type: "hangoutsMeet" } } } });
  });
  it("keeps answers, the user and rooms when guests change", async () => {
    const r = rig(server);
    const e = await read(r);
    await r.source.update("primary", e as unknown as CalendarEvent, e.ref, { guests: [{ address: "ana@x.example", name: "", optional: false }, { address: "bo@x.example", name: "Bo", optional: true }] }, { scope: "this", notify: true });
    const c = r.calls.at(-1)!;
    expect([c.method, c.path, c.ifMatch, c.query.get("sendUpdates")]).toEqual(["PATCH", "/calendars/primary/events/s1_20261020T170000Z", '"e1"', "all"]);
    expect((c.body!["attendees"] as { email: string; responseStatus?: string }[]).map((a) => [a.email, a.responseStatus])).toEqual([["me@example.com", "accepted"], ["room@x.example", undefined], ["ana@x.example", "accepted"], ["bo@x.example", undefined]]);
  });
  it("splits a series for this and the following ones", async () => {
    const r = rig(server);
    const e = await read(r);
    await r.source.update("primary", e as unknown as CalendarEvent, e.ref, { start: at("2026-10-21T18:00:00Z"), end: at("2026-10-21T18:30:00Z") }, { scope: "following", notify: true });
    const [made, cut] = r.calls.filter((c) => c.method !== "GET");
    expect([made!.method, (made!.body!["recurrence"] as string[])[0], (made!.body!["start"] as { dateTime: string }).dateTime]).toEqual(["POST", "RRULE:FREQ=WEEKLY;BYDAY=WE", "2026-10-21T18:00:00.000Z"]);
    expect(made!.body).not.toHaveProperty("id");
    expect([cut!.path, (cut!.body!["recurrence"] as string[])[0]]).toEqual(["/calendars/primary/events/s1", "RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261020T165959Z"]);
  });
  it("keeps later cancelled and changed days when it splits a series", async () => {
    const day = (d: string, over: object) => ({ ...occurrence, id: `s1_${d}`, originalStartTime: { dateTime: `${d}T10:00:00-07:00` }, start: { dateTime: `${d}T10:00:00-07:00` }, end: { dateTime: `${d}T10:30:00-07:00` }, ...over });
    const r = rig((c) => {
      if (c.path.endsWith("/instances")) return { items: [day("2026-10-13", { status: "cancelled" }), day("2026-10-20", {}), { id: "x", status: "cancelled", originalStartTime: { dateTime: "2026-10-27T10:00:00-07:00" } }, day("2026-11-10", { summary: "Offsite", originalStartTime: { dateTime: "2026-11-10T10:00:00-08:00" }, start: { dateTime: "2026-11-10T15:00:00-08:00" }, end: { dateTime: "2026-11-10T16:00:00-08:00" } })] };
      return c.method === "POST" ? { id: "s2" } : server(c);
    });
    const e = await read(r);
    await r.source.update("primary", e as unknown as CalendarEvent, e.ref, { start: at("2026-10-20T18:00:00Z"), end: at("2026-10-20T18:30:00Z") }, { scope: "following", notify: false });
    const [made, , moved, ...rest] = r.calls.filter((c) => c.method !== "GET");
    // One hour later, on the wall clock: 11:00 in summer time and in winter time.
    expect((made!.body!["recurrence"] as string[]).slice(1)).toEqual(["EXDATE:20261027T180000Z"]);
    expect([moved!.path, moved!.body!["summary"], (moved!.body!["start"] as { dateTime: string }).dateTime]).toEqual(["/calendars/primary/events/s2_20261110T190000Z", "Offsite", "2026-11-10T15:00:00-08:00"]);
    expect(rest).toEqual([]);
  });
  it("shares out added days, and carries guests and reminders of a single day", async () => {
    const dated = { ...series, recurrence: [...series.recurrence, "RDATE;TZID=America/Los_Angeles:20261008T100000,20261022T100000", "EXDATE;TZID=America/Los_Angeles:20261103T100000"] };
    const bo = { email: "bo@x.example" };
    const r = rig((c) => {
      if (c.path.endsWith("/instances")) return { items: [{ ...occurrence, originalStartTime: { dateTime: "2026-10-27T10:00:00-07:00" }, start: { dateTime: "2026-10-27T10:00:00-07:00" }, end: { dateTime: "2026-10-27T10:30:00-07:00" }, attendees: [...series.attendees, bo], reminders: { useDefault: false, overrides: [] } }] };
      return c.method === "POST" ? { id: "s2" } : c.method === "GET" && c.path.endsWith("/s1") ? dated : server(c);
    });
    const e = await read(r);
    await r.source.update("primary", e as unknown as CalendarEvent, e.ref, { title: "New" }, { scope: "following", notify: false });
    const [made, cut, own] = r.calls.filter((c) => c.method !== "GET");
    expect((made!.body!["recurrence"] as string[]).slice(1)).toEqual(["RDATE:20261022T170000Z", "EXDATE:20261103T180000Z"]);
    expect((cut!.body!["recurrence"] as string[]).slice(1)).toEqual(["RDATE;TZID=America/Los_Angeles:20261008T100000"]);
    expect(own!.body).toEqual({ attendees: [...series.attendees, bo], reminders: { useDefault: false, overrides: [] } });
    await r.source.remove("primary", e as unknown as CalendarEvent, e.ref, { scope: "following", notify: false });
    expect((r.calls.at(-1)!.body!["recurrence"] as string[]).slice(1)).toEqual(["RDATE;TZID=America/Los_Angeles:20261008T100000"]);
  });
  it("splits at the usual time when the edited day had been moved, and leaves that day where it was", async () => {
    const moved = { ...occurrence, start: { dateTime: "2026-10-20T12:00:00-07:00", timeZone: "America/Los_Angeles" }, end: { dateTime: "2026-10-20T13:00:00-07:00", timeZone: "America/Los_Angeles" } };
    const r = rig((c) => (c.path.endsWith("/instances") ? { items: [moved] } : c.method === "POST" ? { id: "s2" } : c.method === "GET" && c.path.endsWith("/events") && c.query.get("singleEvents") === "true" ? { items: [moved] } : server(c)));
    const e = await read(r);
    await r.source.update("primary", e as unknown as CalendarEvent, e.ref, { title: "New" }, { scope: "following", notify: false });
    const [made, , own] = r.calls.filter((c) => c.method !== "GET");
    expect([(made!.body!["start"] as { dateTime: string }).dateTime, (made!.body!["end"] as { dateTime: string }).dateTime]).toEqual(["2026-10-20T17:00:00.000Z", "2026-10-20T17:30:00.000Z"]);
    expect([own!.path, own!.body]).toEqual(["/calendars/primary/events/s2_20261020T170000Z", { start: moved.start, end: moved.end }]);
  });
  it("takes the new series back when the old one changed meanwhile", async () => {
    const r = rig((c) => (c.path.endsWith("/instances") ? { items: [] } : c.method === "POST" ? { id: "s2" } : c.method === "PATCH" ? 412 : server(c)));
    const e = await read(r);
    await expect(r.source.update("primary", e as unknown as CalendarEvent, e.ref, { title: "New" }, { scope: "following", notify: false })).rejects.toThrow("changed somewhere else");
    expect([r.calls.at(-1)!.method, r.calls.at(-1)!.path]).toEqual(["DELETE", "/calendars/primary/events/s2"]);
  });
});
