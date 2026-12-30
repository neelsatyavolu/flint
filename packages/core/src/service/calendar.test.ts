import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MacHelper } from "../calendar/macEvents";
import type { Platform } from "../platform";
import type { FlintEvent } from "../types";
import { createFlintService, type FlintService } from "./index";

const NOW = Date.parse("2026-10-20T12:00:00Z");
const HOUR = 3_600_000;
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0)) await f(); });

type G = { id: string; iCalUID: string; summary: string; status: string; start: { dateTime: string }; end: { dateTime: string }; attendees?: { email: string; self?: boolean; responseStatus: string }[]; organizer?: { email: string; self?: boolean } };
const google = (id: string, hours: number, over: Partial<G> = {}): G => ({
  id, iCalUID: `${id}@google.com`, summary: id, status: "confirmed", start: { dateTime: new Date(NOW + hours * HOUR).toISOString() }, end: { dateTime: new Date(NOW + (hours + 1) * HOUR).toISOString() }, organizer: { email: "me@example.com", self: true }, ...over,
});

async function rig(opts: { mac?: MacHelper } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "flint-cal-"));
  const secrets = new Map<string, string>();
  const events: G[] = [
    google("standup", 1), google("invited", 2, { organizer: { email: "ana@x.example" }, attendees: [{ email: "me@example.com", self: true, responseStatus: "needsAction" }] }), google("focus", 2), google("far", 24 * 500),
  ];
  const calls: string[] = [];
  let down = false;
  const platform = {
    dataDir: dir, notify: vi.fn(), openExternal: vi.fn(), calendarHelperPath: null,
    secrets: { get: async (k: string) => secrets.get(k) ?? null, set: async (k: string, v: string) => void secrets.set(k, v), delete: async (k: string) => void secrets.delete(k) },
  } as unknown as Platform;
  const fetchImpl = (async (url: string, init?: { method?: string; body?: string }) => {
    const u = new URL(url);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${decodeURIComponent(u.pathname.replace("/calendar/v3", ""))}`);
    if (down) throw new Error("offline");
    const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    if (u.pathname.endsWith("/calendarList")) return reply({ items: [{ id: "me@example.com", summary: "Me", primary: true, accessRole: "owner" }] });
    const id = u.pathname.split("/events/")[1];
    if (method === "GET" && id) return reply(events.find((e) => e.id === id));
    if (method === "GET") return reply({ items: events.filter((e) => Date.parse(e.start.dateTime) < Date.parse(u.searchParams.get("timeMax")!) && Date.parse(e.end.dateTime) > Date.parse(u.searchParams.get("timeMin")!)) });
    const at = events.findIndex((e) => e.id === id);
    if (method === "DELETE") events.splice(at, 1);
    if (method === "PATCH") events[at] = { ...events[at]!, ...(JSON.parse(init!.body!) as Partial<G>) };
    if (method === "POST") events.push({ ...google("made", 5), ...(JSON.parse(init!.body!) as Partial<G>) });
    return reply({});
  }) as unknown as typeof fetch;
  const service: FlintService = await createFlintService(platform, { now: () => NOW, fetch: fetchImpl, dbPath: join(dir, "t.db"), googleClient: { clientId: "id", clientSecret: "s" },
    googleAuth: async () => ({ email: "me@example.com", name: "Me", accessToken: "tok", refreshToken: "r", expiresAt: NOW + 24 * HOUR, scope: "https://www.googleapis.com/auth/calendar.events" }) as never, ...(opts.mac ? { macCalendar: opts.mac } : {}) });
  cleanup.push(async () => { await service.stop(); rmSync(dir, { recursive: true, force: true }); });
  const seen: FlintEvent[] = [];
  service.subscribe((e) => void seen.push(e));
  return { service, secrets, events, calls, seen, dir, offline: (v: boolean) => { down = v; } };
}

const range = { from: NOW - HOUR, to: NOW + 24 * HOUR };

/** The calendars of this Mac, held in memory. */
function fakeMac(granted = true) {
  const events = [{ id: "m1", uid: "u1", title: "Haircut", start: NOW + 3 * HOUR, end: NOW + 4 * HOUR, allDay: false, zone: "America/Los_Angeles", occurrence: NOW + 3 * HOUR, guests: [], status: "confirmed", busy: true, alerts: [], writable: true }];
  const reminders = [{ id: "r1", title: "Buy milk", dueHasTime: false, done: false, repeats: false }];
  let access = granted ? "granted" : "ask";
  const run: MacHelper = async (q) => {
    if (q["op"] === "access") return { events: access, reminders: access };
    if (q["op"] === "request") { access = "granted"; return {}; }
    if (q["op"] === "calendars") return [{ id: "home", name: "Home", color: "#ff0000", writable: true, account: "iCloud", reminders: false, primary: true, subscribed: false }, { id: "todo", name: "Reminders", color: "#00ff00", writable: true, account: "iCloud", reminders: true, primary: true, subscribed: false }];
    if (q["op"] === "events") return events.filter((e) => e.start < (q["to"] as number) && e.end > (q["from"] as number));
    if (q["op"] === "reminders") return reminders;
    if (q["op"] === "saveReminder") { Object.assign(reminders[0]!, q["reminder"]); return true; }
    if (q["op"] === "save" && !q["id"]) { events.push({ ...events[0]!, id: "m2", uid: "u2", occurrence: 1, ...(q["patch"] as object), alerts: (q["patch"] as { alerts: never[] | null }).alerts ?? [] }); return true; }
    if (q["op"] === "delete") { events.splice(events.findIndex((e) => e.id === q["id"]), 1); return true; }
    return true;
  };
  return { run, events, reminders };
}

describe("the Mac's calendars", () => {
  it("turns on once macOS allows it, and shows events and reminders", async () => {
    const mac = fakeMac(false);
    const { service } = await rig({ mac: mac.run });
    expect(await service.listCalendars()).toEqual([]);
    expect(await service.requestMacCalendarAccess()).toEqual({ events: "granted", reminders: "granted" });
    await service.refreshCalendars();
    expect((await service.getSettings()).calendar.macCalendars).toBe(true);
    const list = await service.listEvents(range);
    expect(list.events.map((e) => e.title)).toEqual(["Haircut"]);
    expect(list.reminders.map((r) => r.title)).toEqual(["Buy milk"]);
    expect(list.problems).toEqual([]);
  });

  it("adds, deletes, hides and recolors, and refuses guests with the reason", async () => {
    const mac = fakeMac();
    const { service } = await rig({ mac: mac.run });
    await service.requestMacCalendarAccess();
    await service.refreshCalendars();
    const home = (await service.listCalendars()).find((c) => c.kind === "events")!;
    const input = { calendarId: home.id, title: "Walk", start: NOW + HOUR, end: NOW + 2 * HOUR, allDay: false, startDate: null, endDate: null, timeZone: "UTC", location: "", description: "", guests: [], rrule: null, alerts: null, busy: true, meet: false };
    await service.createEvent(input);
    expect((await service.listEvents(range)).events.map((e) => e.title)).toEqual(["Walk", "Haircut"]);
    await expect(service.createEvent({ ...input, guests: [{ address: "a@b.co", name: "", optional: false }] })).rejects.toThrow(/doesn't let apps invite/);
    await service.deleteEvent((await service.listEvents(range)).events[0]!.id);
    expect((await service.listEvents(range)).events.map((e) => e.title)).toEqual(["Haircut"]);
    expect(await service.updateCalendar(home.id, { visible: false, color: "#123456" })).toMatchObject({ visible: false, color: "#123456" });
    expect((await service.listEvents(range)).events).toEqual([]);
    await service.refreshCalendars();
    expect((await service.listCalendars()).find((c) => c.id === home.id)).toMatchObject({ visible: false, color: "#123456" });
  });

  it("uses the usual alerts until an event gets its own, and remembers none", async () => {
    const mac = fakeMac();
    const { service } = await rig({ mac: mac.run });
    await service.requestMacCalendarAccess();
    await service.refreshCalendars();
    const alerts = async () => Object.fromEntries((await service.listEvents(range)).events.map((e) => [e.title, e.alerts]));
    expect(await alerts()).toEqual({ Haircut: null });
    const hair = (await service.listEvents(range)).events[0]!;
    await service.setEventAlerts(hair.id, [60, 10]);
    await service.refreshCalendars();
    expect(await alerts()).toEqual({ Haircut: [60, 10] });
    await expect(service.setEventAlerts(hair.id, [-1])).rejects.toThrow(/five alerts/);
    await service.updateEvent(hair.id, { alerts: [] });
    expect(await alerts()).toEqual({ Haircut: [] });
    await service.updateEvent(hair.id, { alerts: null });
    expect(await alerts()).toEqual({ Haircut: null });
    mac.events[0]!.alerts = [15] as never[];
    await service.setEventAlerts(hair.id, null);
    await service.refreshCalendars();
    expect(await alerts()).toEqual({ Haircut: null });
    await service.createEvent({ calendarId: hair.calendarId, title: "Walk", start: NOW + HOUR, end: NOW + 2 * HOUR, allDay: false, startDate: null, endDate: null, timeZone: "UTC", location: "", description: "", guests: [], rrule: null, alerts: [], busy: true, meet: false });
    expect(await alerts()).toEqual({ Walk: [], Haircut: null });
  });

  it("checks off a reminder", async () => {
    const mac = fakeMac();
    const { service } = await rig({ mac: mac.run });
    await service.requestMacCalendarAccess();
    await service.refreshCalendars();
    const [r] = (await service.listEvents(range)).reminders;
    await service.saveReminder({ id: r!.id, done: true });
    expect(mac.reminders[0]!.done).toBe(true);
    expect((await service.listEvents(range)).reminders).toEqual([]);
  });

  it("keeps showing what it knows when reading fails, and says so", async () => {
    const mac = fakeMac();
    let broken = false;
    const { service } = await rig({ mac: async (q) => { if (broken) throw new Error("boom"); return mac.run(q); } });
    await service.requestMacCalendarAccess();
    await service.refreshCalendars();
    broken = true;
    await service.refreshCalendars();
    const list = await service.listEvents(range);
    expect(list.events).toHaveLength(1);
    expect(list.problems).toHaveLength(1);
  });

  it("finds events by any word, coming ones first", async () => {
    const mac = fakeMac();
    const { service } = await rig({ mac: mac.run });
    await service.requestMacCalendarAccess();
    await service.refreshCalendars();
    expect((await service.searchEvents("hair")).map((e) => e.title)).toEqual(["Haircut"]);
    expect(await service.searchEvents("100%")).toEqual([]);
  });
});

describe("a Google calendar", () => {
  const open = async (opts: { mac?: MacHelper } = {}) => {
    const r = await rig(opts);
    await r.service.addGoogleCalendarAccount();
    await r.service.refreshCalendars();
    return r;
  };
  const titles = async (service: FlintService, from = range.from, to = range.to) => (await service.listEvents({ from, to })).events.map((e) => e.title);

  it("reads events, and far ones only when looked at", async () => {
    const { service, seen } = await open();
    expect(await titles(service)).toEqual(["standup", "focus", "invited"]);
    expect(seen.some((e) => e.type === "calendar")).toBe(true);
    // The answer never waits for the network: what was not known yet follows as a change.
    const before = seen.length;
    const far = () => titles(service, NOW + 24 * 495 * HOUR, NOW + 24 * 505 * HOUR);
    expect(await far()).toEqual([]);
    await expect.poll(far).toEqual(["far"]);
    expect(seen.slice(before).some((e) => e.type === "calendar")).toBe(true);
  });

  it("collects invitations without an answer with what they clash with, and answers them", async () => {
    const { service, events } = await open();
    const [p, ...rest] = await service.pendingInvitations();
    expect(rest).toEqual([]);
    expect(p).toMatchObject({ title: "invited", organizer: { address: "ana@x.example" }, clashes: ["focus"] });
    await service.respondToEvent(p!.eventId!, "accepted");
    expect(events.find((e) => e.id === "invited")!.attendees![0]!.responseStatus).toBe("accepted");
    expect(await service.pendingInvitations()).toEqual([]);
  });

  it("changes and deletes events, and won't change someone else's", async () => {
    const { service, events } = await open();
    const list = (await service.listEvents(range)).events;
    await service.updateEvent(list.find((e) => e.title === "focus")!.id, { title: "Deep work", start: NOW + 6 * HOUR, end: NOW + 7 * HOUR });
    expect(await titles(service)).toEqual(["standup", "invited", "Deep work"]);
    await service.deleteEvent(list.find((e) => e.title === "standup")!.id);
    expect(events.some((e) => e.id === "standup")).toBe(false);
    await expect(service.updateEvent(list.find((e) => e.title === "invited")!.id, { title: "x" })).rejects.toThrow(/organizer/);
  });

  it("keeps the events when offline, and drops them with the account", async () => {
    const { service, offline } = await open();
    offline(true);
    await service.refreshCalendars();
    const list = await service.listEvents(range);
    expect(list.events).toHaveLength(3);
    expect(list.problems[0]).toMatchObject({ name: "me@example.com", signIn: false });
    const [account] = await service.listCalendarAccounts();
    await service.removeCalendarAccount(account!.id);
    await service.refreshCalendars();
    expect(await service.listCalendars()).toEqual([]);
  });

  it("shows a meeting once when macOS has a copy of it", async () => {
    const mac = fakeMac();
    Object.assign(mac.events[0]!, { uid: "standup@google.com", title: "standup", start: NOW + HOUR, end: NOW + 2 * HOUR });
    const { service } = await open({ mac: mac.run });
    await service.requestMacCalendarAccess();
    await service.refreshCalendars();
    expect(await titles(service)).toEqual(["standup", "focus", "invited"]);
  });
});
