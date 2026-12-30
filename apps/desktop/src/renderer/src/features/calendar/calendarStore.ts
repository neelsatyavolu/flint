import { createStore, useStore } from "zustand";
import type { CalendarEvent, CalendarEventInput, CalendarEventPatch, CalendarInfo, CalendarProblem, CalendarReminder, EventScope, PendingInvitation, RsvpResponse } from "@flint/core";
import { flint } from "../../lib/api";
import { readStored, writeStored } from "../../lib/storage";
import { navStore } from "../../state/nav";
import { addDays, at, dayOf } from "./dates";

export type CalendarMode = "day" | "week" | "month" | "agenda";
/** What the editor works on. `id` null: a new event. */
/** `chosen`: the user picked the day or time before typing, so words that name neither leave it alone. */
export type EventDraft = CalendarEventInput & { id: string | null; original: CalendarEvent | null; chosen: boolean; /** Email the guests about a new event. */ invite: boolean; /** The list to add it to when it is a reminder. */ listId: string | null };
type Change = { event: CalendarEvent; patch: CalendarEventPatch | null };

export type CalendarState = {
  mode: CalendarMode;
  /** The day in focus. */
  day: string;
  calendars: CalendarInfo[];
  events: CalendarEvent[];
  reminders: CalendarReminder[];
  problems: CalendarProblem[];
  pending: PendingInvitation[];
  loaded: { from: number; to: number } | null;
  /** The calendars were asked for at least once, so "none" means none. */
  ready: boolean;
  openId: string | null;
  draft: EventDraft | null;
  /** A change waiting for "which ones?" or "tell the guests?". */
  ask: Change | null;
};

const MODE_KEY = "flint.calendarMode";
const MARGIN_DAYS = 45;
const storedMode = (): CalendarMode => { const m = readStored(MODE_KEY); return m === "day" || m === "month" || m === "agenda" ? m : "week"; };

export const calendarStore = createStore<CalendarState>(() => ({
  mode: storedMode(), day: dayOf(Date.now()), calendars: [], events: [], reminders: [], problems: [], pending: [], loaded: null, ready: false, openId: null, draft: null, ask: null,
}));
export const useCalendar = <T,>(pick: (s: CalendarState) => T): T => useStore(calendarStore, pick);
const { getState: get, setState: set } = calendarStore;

// Changes shown before the provider confirmed them, by event id. Null: deleted. They are laid over every reading until done.
const waiting = new Map<string, CalendarEvent | null>();
let read: CalendarEvent[] = [];
let turn = 0;
const show = (): void => {
  const known = read.flatMap((e) => (waiting.has(e.id) ? waiting.get(e.id) ?? [] : e));
  const made = [...waiting].flatMap(([id, e]) => (e && !read.some((r) => r.id === id) ? e : []));
  set({ events: [...known, ...made] });
};

async function load(from: number, to: number): Promise<void> {
  const mine = ++turn;
  const [range, calendars] = await Promise.all([flint.listEvents({ from, to }), flint.listCalendars()]);
  if (mine !== turn) return;
  read = range.events;
  set({ calendars, reminders: range.reminders, problems: range.problems, loaded: { from, to }, ready: true });
  show();
}

/** Makes sure these days are there. Reads well past them, so moving on is instant. */
export function ensureDays(first: string, last: string): void {
  const { loaded } = get();
  const [from, to] = [at(first), at(addDays(last, 1))];
  if (loaded && loaded.from <= from && loaded.to >= to) return;
  const wide = { from: at(addDays(first, -MARGIN_DAYS)), to: at(addDays(last, MARGIN_DAYS + 1)) };
  // What is on screen first when it was never read; the margin right after.
  void load(wide.from, wide.to).catch(() => set({ ready: true }));
}

export async function reloadCalendar(): Promise<void> {
  const { loaded } = get();
  await Promise.all([
    loaded ? load(loaded.from, loaded.to) : flint.listCalendars().then((calendars) => set({ calendars, ready: true })),
    loadPending(),
  ]).catch(() => undefined);
}
export const loadPending = (): Promise<void> => flint.pendingInvitations().then((pending) => set({ pending }), () => undefined);

const timers: { calendar?: ReturnType<typeof setTimeout>; mail_changed?: ReturnType<typeof setTimeout> } = {};
let started = false;
/** Follows the engine: called once by whoever shows the calendar first. */
export function startCalendar(): void {
  if (started) return;
  started = true;
  void loadPending();
  flint.subscribe((e) => {
    if (e.type !== "calendar" && e.type !== "mail_changed") return;
    clearTimeout(timers[e.type]);
    timers[e.type] = setTimeout(() => void (e.type === "calendar" ? reloadCalendar() : loadPending()), e.type === "calendar" ? 60 : 600);
  });
}

// ---------- moving around ----------

export const goDay = (day: string, mode?: CalendarMode): void => {
  if (mode && mode !== get().mode) writeStored(MODE_KEY, mode);
  set({ day, ...(mode ? { mode } : {}) });
};
export const setMode = (mode: CalendarMode): void => goDay(get().day, mode);
export const openEvent = (id: string | null): void => set({ openId: id, draft: null });
export const closeRail = (): void => set({ openId: null, draft: null });
/** Opens the Calendar page on an event or a day. */
export function showInCalendar(day: string, id: string | null = null): void {
  navStore.getState().go({ view: "calendar" });
  set({ day, openId: id, draft: null });
}

// ---------- changing events ----------

export const defaultCalendar = (preferred: string | null, calendars = get().calendars): CalendarInfo | undefined => {
  const open = calendars.filter((c) => c.kind === "events" && c.writable);
  return open.find((c) => c.id === preferred) ?? open.find((c) => c.isPrimary && c.canInvite) ?? open.find((c) => c.isPrimary) ?? open[0];
};

export type NewEvent = Partial<Omit<CalendarEventInput, "calendarId">> & { calendarId?: string };
export function newDraft(from: NewEvent, settings: { defaultCalendarId: string | null; defaultMinutes: number }): EventDraft {
  const next = new Date();
  next.setMinutes(next.getMinutes() < 30 ? 30 : 60, 0, 0);
  const start = from.start ?? next.getTime();
  return {
    id: null, original: null, invite: true, listId: null, chosen: from.start !== undefined || Boolean(from.startDate), calendarId: from.calendarId ?? defaultCalendar(settings.defaultCalendarId)?.id ?? "", title: "", end: start + settings.defaultMinutes * 60_000, allDay: false, startDate: null, endDate: null,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, location: "", description: "", guests: [], rrule: null, alerts: null, busy: true, meet: false, ...from, start,
  };
}
export const startDraft = (draft: EventDraft): void => set({ draft, openId: null });
export const editDraft = (patch: Partial<EventDraft>): void => { const { draft } = get(); if (draft) set({ draft: { ...draft, ...patch } }); };

export function draftOf(e: CalendarEvent): EventDraft {
  return {
    id: e.id, original: e, chosen: true, invite: true, listId: null, calendarId: e.calendarId, title: e.title, start: e.start, end: e.end, allDay: e.allDay, startDate: e.startDate, endDate: e.endDate,
    timeZone: e.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, location: e.location ?? "", description: e.description ?? "",
    guests: e.guests.filter((g) => !g.isYou && !g.isOrganizer).map(({ address, name, optional }) => ({ address, name, optional })), rrule: e.rrule, alerts: e.alerts, busy: e.busy, meet: e.conference?.kind === "meet",
  };
}

/** Only what the editor changed: a field left alone must not overwrite what someone else wrote meanwhile. */
export function patchOf(draft: EventDraft): CalendarEventPatch {
  if (!draft.original) return draft;
  const was = draftOf(draft.original);
  const fields = ["title", "location", "description", "guests", "rrule", "alerts", "busy", "meet"] as const;
  const patch: CalendarEventPatch = Object.fromEntries(fields.filter((f) => JSON.stringify(was[f]) !== JSON.stringify(draft[f])).map((f) => [f, draft[f]]));
  const timed = (["allDay", "startDate", "endDate", "timeZone", ...(draft.allDay ? [] : ["start", "end"] as const)] as const).some((f) => was[f] !== draft[f]);
  return timed ? { ...patch, start: draft.start, end: draft.end, allDay: draft.allDay, startDate: draft.startDate, endDate: draft.endDate, timeZone: draft.timeZone } : patch;
}

const looks = (e: CalendarEvent, p: CalendarEventPatch): CalendarEvent => {
  const { guests, meet: _m, alerts, ...plain } = p;
  return {
    ...e, ...plain, ...(alerts !== undefined ? { alerts } : {}),
    ...(guests ? { guests: [...e.guests.filter((g) => g.isYou || g.isOrganizer), ...guests.map((g) => ({ response: "needs-action" as const, isYou: false, isOrganizer: false, ...e.guests.find((o) => o.address === g.address), ...g }))] } : {}),
  };
};

let made = 0;
/** Shows `look` at once, runs the change, and puts things back when it fails. */
async function optimistic(id: string, look: CalendarEvent | null, job: () => Promise<unknown>): Promise<void> {
  waiting.set(id, look);
  show();
  try {
    await job();
    await reloadCalendar();
  } finally {
    if (waiting.get(id) === look) waiting.delete(id);
    show();
  }
}

export async function createEvent({ id: _i, original: _o, chosen: _c, invite: _n, listId: _l, ...input }: EventDraft, notify: boolean): Promise<void> {
  const id = `new:${++made}`;
  const look: CalendarEvent = {
    id, uid: id, calendarId: input.calendarId, title: input.title || "(No title)", start: input.start, end: input.end, allDay: input.allDay, startDate: input.startDate, endDate: input.endDate, timeZone: input.timeZone,
    location: input.location || null, description: input.description || null, conference: null, guests: input.guests.map((g) => ({ ...g, response: "needs-action", isYou: false, isOrganizer: false })), organizer: null, yourResponse: null,
    status: "confirmed", busy: input.busy, repeats: Boolean(input.rrule), rrule: input.rrule, repeatText: null, alerts: input.alerts, editable: false, link: null,
  };
  await optimistic(id, look, () => flint.createEvent({ ...input, title: look.title }, { notify }));
}
export const changeEvent = (event: CalendarEvent, patch: CalendarEventPatch, opts: { scope: EventScope; notify: boolean }): Promise<void> =>
  optimistic(event.id, looks(event, patch), () => flint.updateEvent(event.id, patch, opts));
/** The alerts of an event and its other occurrences, kept on this computer. */
export const setAlerts = (event: CalendarEvent, minutes: number[] | null): Promise<void> => optimistic(event.id, { ...event, alerts: minutes }, () => flint.setEventAlerts(event.id, minutes));
export async function removeEvent(event: CalendarEvent, opts: { scope: EventScope; notify: boolean }): Promise<void> {
  if (get().openId === event.id) set({ openId: null });
  await optimistic(event.id, null, () => flint.deleteEvent(event.id, opts));
}
export async function answerEvent(event: CalendarEvent, response: RsvpResponse, scope: EventScope = "all"): Promise<void> {
  set({ pending: get().pending.filter((p) => p.eventId !== event.id) });
  await optimistic(event.id, { ...event, yourResponse: response, guests: event.guests.map((g) => (g.isYou ? { ...g, response } : g)) }, () => flint.respondToEvent(event.id, response, scope)).catch(async (error: unknown) => {
    await loadPending();
    throw error;
  });
}
export async function answerPending(p: PendingInvitation, response: RsvpResponse): Promise<void> {
  set({ pending: get().pending.filter((x) => x.uid !== p.uid) });
  try {
    if (p.eventId) await flint.respondToEvent(p.eventId, response, "all");
    else if (p.messageId !== null) await flint.rsvp(p.messageId, response);
    await reloadCalendar();
  } catch (error) {
    await loadPending();
    throw error;
  }
}
export async function setCalendar(id: string, patch: { visible?: boolean; color?: string | null }): Promise<void> {
  set({ calendars: get().calendars.map((c) => (c.id === id ? { ...c, ...patch, color: patch.color ?? c.color } : c)) });
  await flint.updateCalendar(id, patch);
}
export async function checkReminder(r: CalendarReminder, done: boolean): Promise<void> {
  set({ reminders: get().reminders.map((x) => (x.id === r.id ? { ...x, done } : x)) });
  await flint.saveReminder({ id: r.id, done }).catch(async (error: unknown) => { await reloadCalendar(); throw error; });
}
export async function addReminder(input: { calendarId: string; title: string; due: number | null; dueHasTime: boolean }): Promise<void> {
  await flint.saveReminder({ id: null, ...input });
  await reloadCalendar();
}
/** Whether a change needs a question first: which occurrences, or whether to email people. */
export const needsAsking = (e: CalendarEvent): boolean => e.repeats || e.guests.some((g) => !g.isYou);
export const askChange = (change: Change | null): void => set({ ask: change });
