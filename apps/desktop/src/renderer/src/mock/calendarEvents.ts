import type { CalendarEvent, CalendarEventPatch, CalendarGuest, CalendarInfo, CalendarReminder, FlintApi, FlintEvent, InviteResponse } from "@flint/core";
import { FlintError } from "@flint/core/types";
import { ME, PEOPLE as P } from "./people";

// A made-up calendar around "now" for the preview and tests. Repeating events are written out day by day.
const MIN = 60_000;
const DAY = 86_400_000;
const pad = (n: number): string => String(n).padStart(2, "0");
const key = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const CALENDARS: CalendarInfo[] = [
  ["work", "Work", "#3b7de0", true, true], ["personal", "Personal", "#2f9e6e", true, false], ["family", "Family", "#c25ba8", true, false], ["holidays", "Holidays", "#b98a1d", false, false],
].map(([id, name, color, writable, isPrimary]) => ({
  id: id as string, sourceId: "mail:gmail", sourceName: ME.gmail, provider: "google", kind: "events", name: name as string, color: color as string, writable: writable as boolean, canInvite: writable as boolean, canMeet: writable as boolean, visible: true, isPrimary: isPrimary as boolean,
}));
const REMINDERS: CalendarInfo = { ...CALENDARS[0]!, id: "todo", sourceId: "mac", sourceName: "iCloud", provider: "mac", kind: "reminders", name: "Reminders", color: "#e0663b", canInvite: false, canMeet: false, isPrimary: false };

function build(now: number): { events: CalendarEvent[]; reminders: CalendarReminder[] } {
  const slot = (day: number, hour: number, minute: number): number => { const d = new Date(now); d.setDate(d.getDate() + day); d.setHours(hour, minute, 0, 0); return d.getTime(); };
  const weekday = (day: number): number => new Date(slot(day, 12, 0)).getDay();
  const guest = (a: { name: string; address: string }, response: InviteResponse, over: Partial<CalendarGuest> = {}): CalendarGuest => ({ name: a.name, address: a.address, response, optional: false, isYou: false, isOrganizer: false, ...over });
  const you = (response: InviteResponse, isOrganizer = false) => guest({ name: "Alex Rivera", address: ME.gmail }, response, { isYou: true, isOrganizer });
  const events: CalendarEvent[] = [];
  const add = (id: string, day: number, h: number, m: number, minutes: number, title: string, over: Partial<CalendarEvent> = {}): void => {
    const start = slot(day, h, m);
    events.push({
      id: `${id}@${day}`, calendarId: "work", uid: `${id}@demo`, title, start, end: start + minutes * MIN, allDay: false, startDate: null, endDate: null, timeZone: "America/Los_Angeles", location: null, description: null, conference: null, guests: [],
      organizer: null, yourResponse: null, status: "confirmed", busy: true, repeats: false, rrule: null, repeatText: null, alerts: null, editable: true, link: null, ...over,
    });
  };
  const bar = (id: string, day: number, days: number, title: string, over: Partial<CalendarEvent> = {}): void => {
    const [a, b] = [key(new Date(slot(day, 12, 0))), key(new Date(slot(day + days, 12, 0)))];
    add(id, day, 0, 0, 0, title, { allDay: true, startDate: a, endDate: b, start: Date.parse(`${a}T00:00:00Z`), end: Date.parse(`${b}T00:00:00Z`), timeZone: null, busy: false, ...over });
  };
  const meet = (code: string) => ({ kind: "meet" as const, url: `https://meet.example/${code}`, label: "Google Meet", code: null, phone: null });
  const theirs = (a: { name: string; address: string }) => ({ organizer: a, editable: false });
  for (let d = -40; d <= 75; d++) {
    const w = weekday(d);
    if (w >= 1 && w <= 5) add("standup", d, 9, 30, 15, "Standup", { repeats: true, rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", repeatText: "Every weekday", conference: meet("sta-ndup"), organizer: { name: "Alex Rivera", address: ME.gmail }, guests: [you("accepted", true), guest(P.priya, "accepted"), guest(P.tomas, "accepted")] });
    if (w === 2 || w === 4) add("run", d, 7, 0, 45, "Morning run", { calendarId: "personal", repeats: true, rrule: "FREQ=WEEKLY;BYDAY=TU,TH", repeatText: "Weekly on Tuesday, Thursday" });
    if (w === 3) add("crit", d, 14, 0, 60, "Design critique", { repeats: true, rrule: "FREQ=WEEKLY;BYDAY=WE", repeatText: "Weekly on Wednesday", location: "Room 4", conference: meet("crit-ique"), ...theirs(P.priya), yourResponse: "accepted", guests: [guest(P.priya, "accepted", { isOrganizer: true }), you("accepted"), guest(P.sofia, "tentative"), guest(P.daniel, "accepted", { optional: true })] });
    if (w === 0) add("dinner", d, 18, 0, 120, "Family dinner", { calendarId: "family", repeats: true, rrule: "FREQ=WEEKLY;BYDAY=SU", repeatText: "Weekly on Sunday", location: "Mom's place" });
  }
  add("roadmap", 0, 11, 0, 60, "Q1 roadmap", { conference: meet("roa-dmap"), description: "Agenda\n1. What shipped\n2. What moves to January\n3. Hiring", organizer: { name: "Alex Rivera", address: ME.gmail }, guests: [you("accepted", true), guest(P.priya, "accepted"), guest(P.omar, "needs-action"), guest(P.meiling, "declined")] });
  add("lunch", 0, 12, 30, 60, "Lunch with Sofia", { calendarId: "personal", location: "Tartine Manufactory" });
  add("overlap", 0, 13, 0, 60, "Vendor call", { yourResponse: "tentative", ...theirs(P.omar), guests: [guest(P.omar, "accepted", { isOrganizer: true }), you("tentative")], conference: { kind: "zoom", url: "https://zoom.example/j/84512345678", label: "Zoom", code: "845 1234 5678", phone: null } });
  add("focus", 0, 15, 30, 90, "Focus time", { busy: true });
  add("invite", 1, 14, 0, 45, "Launch review", { yourResponse: "needs-action", ...theirs(P.meiling), guests: [guest(P.meiling, "accepted", { isOrganizer: true }), you("needs-action"), guest(P.tomas, "accepted")], conference: meet("lau-nch") });
  add("dentist", 1, 14, 15, 45, "Dentist", { calendarId: "personal", location: "450 Sutter St" });
  add("interview", 2, 10, 30, 60, "Interview: Daniel Osei", { guests: [you("accepted", true), guest(P.sofia, "accepted")], organizer: { name: "Alex Rivera", address: ME.gmail } });
  add("concert", 2, 20, 0, 180, "Concert at the Fillmore", { calendarId: "personal", location: "The Fillmore" });
  add("declined", 3, 11, 0, 30, "Sales sync", { yourResponse: "declined", ...theirs(P.omar), guests: [guest(P.omar, "accepted", { isOrganizer: true }), you("declined")] });
  bar("trip", 4, 4, "Lake Tahoe", { calendarId: "family" });
  bar("holiday", 1, 1, "New Year's Eve", { calendarId: "holidays", editable: false });
  bar("bday", 0, 1, "Priya's birthday", { calendarId: "holidays", editable: false });
  const at = (d: number, h: number) => slot(d, h, 0);
  const reminder = (id: string, title: string, due: number | null, dueHasTime = true): CalendarReminder => ({ id, calendarId: "todo", title, notes: null, due, dueHasTime, done: false, repeats: false });
  return { events, reminders: [reminder("r1", "Send the contract back", at(0, 16)), reminder("r2", "Water the plants", at(0, 0), false), reminder("r3", "Book the ski rental", at(1, 9)), reminder("r4", "Renew passport", null)] };
}

type MockCalendarApi = Pick<FlintApi, "listCalendars" | "updateCalendar" | "listEvents" | "searchEvents" | "createEvent" | "updateEvent" | "deleteEvent" | "setEventAlerts" | "respondToEvent" | "refreshCalendars" | "pendingInvitations" | "saveReminder" | "deleteReminder" | "macCalendarAccess" | "requestMacCalendarAccess">;

export function mockCalendarApi({ now, emit, latency }: { now: () => number; emit: (e: FlintEvent) => void; latency: number }): MockCalendarApi {
  let { events, reminders } = build(now());
  let calendars = [...CALENDARS, REMINDERS];
  let made = 0;
  let access: "ask" | "granted" = "ask";
  const pause = (least = 0) => new Promise<void>((r) => setTimeout(r, Math.max(latency, least)));
  const changed = () => emit({ type: "calendar" });
  const shown = () => { const on = new Set(calendars.filter((c) => c.visible).map((c) => c.id)); return events.filter((e) => on.has(e.calendarId)); };
  const find = (id: string): CalendarEvent => { const e = events.find((x) => x.id === id); if (!e) throw new FlintError("not_found", "That event is no longer on your calendar."); return e; };
  const same = (e: CalendarEvent, id: string, scope: string | undefined): boolean => { const one = find(id); return e.id === id || (one.repeats && e.uid === one.uid && (scope === "all" || (scope === "following" && e.start >= one.start))); };
  const guests = (list: CalendarEventPatch["guests"], old: CalendarGuest[]): CalendarGuest[] | undefined => list && (list.length === 0 ? [] : [
    old.find((g) => g.isYou) ?? { name: "Alex Rivera", address: ME.gmail, response: "accepted", optional: false, isYou: true, isOrganizer: true },
    ...list.map((g) => ({ response: "needs-action" as const, isYou: false, isOrganizer: false, ...old.find((o) => o.address === g.address), ...g })),
  ]);
  return {
    async listCalendars() { return calendars; },
    async updateCalendar(id, { visible, color }) {
      calendars = calendars.map((c) => (c.id === id ? { ...c, ...(visible === undefined ? {} : { visible }), ...(color ? { color } : {}) } : c));
      changed();
      return calendars.find((c) => c.id === id)!;
    },
    async listEvents({ from, to }) {
      if (latency) await pause();
      return { events: shown().filter((e) => e.start < to && e.end >= from).sort((a, b) => a.start - b.start), reminders: calendars.find((c) => c.id === "todo")!.visible ? reminders.filter((r) => !r.done || (r.due ?? 0) >= from) : [], problems: [], syncedAt: now() };
    },
    async searchEvents(query) {
      const words = query.toLowerCase().split(/\s+/);
      const hit = shown().filter((e) => words.every((w) => [e.title, e.location, ...e.guests.map((g) => g.name)].join(" ").toLowerCase().includes(w)));
      const once = [...new Map([...hit].filter((e) => e.end >= now()).reverse().map((e) => [e.uid, e])).values()].reverse();
      return [...once, ...hit.filter((e) => e.end < now() && !once.some((o) => o.uid === e.uid)).reverse().filter((e, i, l) => l.findIndex((x) => x.uid === e.uid) === i)].slice(0, 50);
    },
    async createEvent(input) {
      await pause(200);
      const n = ++made;
      const { guests: list, meet, rrule, ...plain } = input;
      const times = rrule && /FREQ=(DAILY|WEEKLY)/.test(rrule) ? (/DAILY/.test(rrule) ? 30 : 10) : 1;
      const step = rrule && /DAILY/.test(rrule) ? DAY : 7 * DAY;
      events = [...events, ...Array.from({ length: times }, (_, i): CalendarEvent => ({
        ...plain, id: `made${n}@${i}`, uid: `made${n}`, start: input.start + i * step, end: input.end + i * step, location: input.location || null, description: input.description || null, rrule, repeats: Boolean(rrule), repeatText: rrule ? "Repeats" : null,
        conference: meet ? { kind: "meet", url: "https://meet.example/new-call", label: "Google Meet", code: null, phone: null } : null, guests: guests(list, []) ?? [], organizer: list.length ? { name: "Alex Rivera", address: ME.gmail } : null, yourResponse: null, status: "confirmed", editable: true, link: null,
      }))];
      changed();
    },
    async updateEvent(id, patch, opts) {
      await pause(200);
      const one = find(id);
      const { guests: list, meet: _m, ...plain } = patch;
      const by = (patch.start ?? one.start) - one.start;
      const length = (patch.end ?? one.end) - (patch.start ?? one.start);
      const hit = new Set(events.filter((e) => same(e, id, opts?.scope)).map((e) => e.id));
      events = events.map((e) => (hit.has(e.id) ? { ...e, ...plain, start: e.start + by, end: e.start + by + length, ...(list ? { guests: guests(list, e.guests)! } : {}) } : e));
      changed();
    },
    async deleteEvent(id, opts) {
      await pause(150);
      const hit = new Set(events.filter((e) => same(e, id, opts?.scope)).map((e) => e.id));
      events = events.filter((e) => !hit.has(e.id));
      changed();
    },
    async setEventAlerts(id, minutes) {
      const { uid } = find(id);
      events = events.map((e) => (e.uid === uid ? { ...e, alerts: minutes } : e));
      changed();
    },
    async respondToEvent(id, response) {
      await pause(200);
      const { uid } = find(id);
      events = events.map((e) => (e.uid === uid ? { ...e, yourResponse: response, guests: e.guests.map((g) => (g.isYou ? { ...g, response } : g)) } : e));
      changed();
    },
    async refreshCalendars() { await pause(300); changed(); },
    async pendingInvitations() {
      const busy = events.filter((e) => e.busy && !e.allDay && e.yourResponse !== "needs-action" && e.yourResponse !== "declined");
      return events.filter((e) => e.yourResponse === "needs-action" && e.end > now()).map((e) => ({
        uid: e.uid, title: e.title, start: e.start, end: e.end, allDay: e.allDay, startDate: e.startDate, location: e.location ?? e.conference?.label ?? null, organizer: e.organizer, guestCount: e.guests.length, repeats: e.repeats,
        clashes: busy.filter((b) => b.start < e.end && b.end > e.start).map((b) => b.title), eventId: e.id, messageId: null, threadId: null, accountId: null,
      }));
    },
    async saveReminder({ id, calendarId: _c, ...rest }) {
      reminders = id ? reminders.map((r) => (r.id === id ? { ...r, ...rest } : r)) : [...reminders, { id: `r${++made}x`, calendarId: "todo", title: rest.title ?? "", notes: null, due: rest.due ?? null, dueHasTime: rest.dueHasTime ?? false, done: false, repeats: false }];
      changed();
    },
    async deleteReminder(id) { reminders = reminders.filter((r) => r.id !== id); changed(); },
    async macCalendarAccess() { return { events: access, reminders: access }; },
    async requestMacCalendarAccess() { await pause(500); access = "granted"; if (!calendars.some((c) => c.id === "home")) calendars = [...calendars, { ...REMINDERS, id: "home", kind: "events", name: "Home", color: "#8c62b8" }]; changed(); return { events: access, reminders: access }; },
  };
}
