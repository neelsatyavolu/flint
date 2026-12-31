// The calendars and reminders set up in macOS, through a small helper (apps/calendar-helper) that talks to EventKit. The helper
// answers one request and exits, so nothing stays running.
import { spawn } from "node:child_process";
import { FlintError } from "../types";
import { cleanDescription, findConference } from "./conference";
import { summarizeRecurrence } from "./recurrence";
import { startWall } from "./moves";
import { responseOf, type CalendarSource, type EventRef, type RemoteCalendar, type RemoteEvent, type RemoteReminder } from "./source";
import type { MacCalendarAccess } from "./types";

type MacRef = Extract<EventRef, { kind: "mac" }>;
export type MacHelper = (request: Record<string, unknown>) => Promise<unknown>;

const TIMEOUT_MS = 30_000;
const CODES = { denied: "permission", not_found: "not_found", invalid: "invalid" } as const;

export function macHelper(path: string): MacHelper {
  return (request) => new Promise((resolve, reject) => {
    // Asking for permission waits for a person.
    const child = spawn(path, [], { stdio: ["pipe", "pipe", "ignore"], ...(request["op"] === "request" ? {} : { timeout: TIMEOUT_MS }) });
    const chunks: Buffer[] = [];
    const broken = () => reject(new FlintError("internal", "Penfold couldn't read the calendars on this Mac."));
    child.on("error", broken);
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.on("close", () => {
      let reply: { result?: unknown; error?: string; message?: string };
      try { reply = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof reply; } catch { return broken(); }
      if (reply.error) return reject(new FlintError(CODES[reply.error as keyof typeof CODES] ?? "internal", reply.message ?? "The Mac's calendar did not accept that."));
      resolve(reply.result);
    });
    child.stdin.end(JSON.stringify(request));
  });
}

type RawCalendar = { id: string; name: string; color: string; writable: boolean; account: string; reminders: boolean; primary: boolean; subscribed: boolean };
type RawEvent = {
  id: string; uid: string; title: string; start: number; end: number; allDay: boolean; startDate?: string; endDate?: string; zone?: string; occurrence: number; location?: string; notes?: string; url?: string;
  guests: { name: string; address: string; response: string; optional: boolean; you: boolean; organizer: boolean }[]; organizer?: { name: string; address: string; you: boolean };
  status: string; busy: boolean; rrule?: string; alerts: number[]; writable: boolean;
};
type RawReminder = { id: string; title: string; notes?: string; due?: number; dueHasTime: boolean; done: boolean; repeats: boolean };

export function fromMac(e: RawEvent): RemoteEvent {
  const description = e.notes ?? "";
  const conference = findConference({ location: e.location ?? null, url: e.url ?? null, description });
  const base = { start: e.start, end: e.end, allDay: e.allDay, startDate: e.startDate ?? null, endDate: e.endDate ?? null, timeZone: e.allDay ? null : e.zone ?? null };
  const you = e.guests.find((g) => g.you);
  return {
    key: `${e.id}@${e.occurrence}`, ref: { kind: "mac", id: e.id, occurrence: e.occurrence }, uid: e.uid, title: e.title || "(No title)", ...base,
    location: e.location && e.location !== conference?.url ? e.location : null, description: cleanDescription(description, conference?.url), conference,
    guests: e.guests.map((g) => ({ name: g.name, address: g.address, response: responseOf(g.response), optional: g.optional, isYou: g.you, isOrganizer: g.organizer })),
    organizer: e.organizer ? { name: e.organizer.name, address: e.organizer.address } : null, yourResponse: you && !e.organizer?.you ? responseOf(you.response) : null,
    status: e.status === "tentative" || e.status === "cancelled" ? e.status : "confirmed", busy: e.busy,
    repeats: Boolean(e.rrule), rrule: e.rrule ?? null, repeatText: e.rrule ? summarizeRecurrence(e.rrule, startWall(base), base.timeZone) : null,
    alerts: e.alerts.length ? e.alerts : null, editable: e.writable && (!e.organizer || e.organizer.you), link: null,
  };
}

export const macAccess = async (run: MacHelper): Promise<MacCalendarAccess> => (await run({ op: "access" })) as MacCalendarAccess;

/** `connected`: is this macOS account already in Penfold directly? Its calendars then start hidden, so nothing shows twice. */
export function macSource(run: MacHelper, connected: (account: string) => boolean): CalendarSource {
  const ask = <T>(request: Record<string, unknown>): Promise<T> => run(request) as Promise<T>;
  return {
    id: "mac", name: "This Mac", provider: "mac",
    async calendars() {
      return (await ask<RawCalendar[]>({ op: "calendars" })).map((c): RemoteCalendar => ({
        key: c.id, kind: c.reminders ? "reminders" : "events", name: c.name, color: c.color, writable: c.writable, canInvite: false, canMeet: false, isPrimary: c.primary && !c.reminders,
        version: null, group: c.account || "On this Mac", startHidden: !c.reminders && connected(c.account),
      }));
    },
    events: async (calendar, from, to) => (await ask<RawEvent[]>({ op: "events", calendar, from, to })).map(fromMac),
    create: async (calendar, input) => { await ask({ op: "save", calendar, patch: input }); },
    update: async (_calendar, _event, ref, patch, { scope }) => { await ask({ op: "save", id: (ref as MacRef).id, occurrence: (ref as MacRef).occurrence, scope, patch: patch.alerts === null ? { ...patch, alerts: [] } : patch }); },
    remove: async (_calendar, _event, ref, { scope }) => { await ask({ op: "delete", id: (ref as MacRef).id, occurrence: (ref as MacRef).occurrence, scope }); },
    reminders: async (calendar) => (await ask<RawReminder[]>({ op: "reminders", calendar })).map((r): RemoteReminder => ({
      key: r.id, title: r.title, notes: r.notes ?? null, due: r.due ?? null, dueHasTime: r.dueHasTime, done: r.done, repeats: r.repeats,
    })),
    saveReminder: async (calendar, reminder) => { await ask({ op: "saveReminder", calendar, reminder }); },
    removeReminder: async (_calendar, id) => { await ask({ op: "deleteReminder", id }); },
  };
}
