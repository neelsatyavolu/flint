import { parseQuickEvent } from "@flint/core/calendar/quickAdd";
import type { CalendarInfo } from "@flint/core";
import type { EventDraft } from "./calendarStore";
import { addDays, at, dayOf, daysBetween, minutesOf } from "./dates";
import { isValidEmail } from "../compose/recipients";

/** What a typed line fills in: only what it names, over the draft as it was opened. */
export type Typed = Partial<EventDraft> & { title: string };
export type When = Pick<EventDraft, "allDay" | "start" | "end" | "startDate" | "endDate">;

const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** "/Work" picks a calendar by the start of its name. */
function calendarIn(text: string, calendars: CalendarInfo[]): { rest: string; id?: string } {
  const m = /(?:^|\s)\/(\S+)/.exec(text);
  const tag = m ? plain(m[1]!) : "";
  const hit = tag ? calendars.find((c) => plain(c.name) === tag) ?? calendars.find((c) => plain(c.name).startsWith(tag)) : undefined;
  return m && hit ? { rest: `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`, id: hit.id } : { rest: text };
}

/** Reads "Lunch with Ana tomorrow 12:30 at Tartine /Work". */
export function readLine(text: string, base: EventDraft, calendars: CalendarInfo[], whenOnly = false, now = Date.now()): { typed: Typed; dated: boolean } {
  const { rest, id } = calendarIn(text, calendars);
  const usual = Math.max(5, Math.round((base.end - base.start) / 60_000));
  const q = parseQuickEvent(rest, { today: dayOf(now), nowMinutes: minutesOf(now), defaultMinutes: usual, whenOnly });
  const guests = q.guests.filter(isValidEmail).map((address) => ({ address, name: "", optional: false }));
  const typed: Typed = {
    title: q.title, ...(id ? { calendarId: id } : {}), ...(q.rrule ? { rrule: q.rrule } : {}), ...(q.location ? { location: q.location } : {}),
    ...(guests.length ? { guests } : {}), ...(q.alerts ? { alerts: q.alerts } : {}), ...(q.meet ? { meet: true } : {}),
  };
  if (!q.dated && !q.says.length) return { typed, dated: false };
  const baseDay = base.allDay ? base.startDate! : dayOf(base.start);
  const day = q.says.day || !base.chosen ? q.date : baseDay;
  // "Lunch tomorrow" typed on an hour picked in the grid keeps that hour, and "tomorrow for 45 min" needs one.
  const keepsHour = !base.allDay && q.minutes === null && q.days === 1 && (base.chosen || q.says.length) && !/\ball[- ]day\b/i.test(rest);
  const minutes = keepsHour ? minutesOf(base.start) : q.minutes;
  return { typed: { ...typed, ...whenOf(minutes === null ? { day, days: q.says.day || q.days > 1 || !base.allDay ? q.days : undefined } : { day, minutes, length: keepsHour && !q.says.length ? usual : q.length }, base) }, dated: true };
}

function whenOf(w: { day: string; days?: number } | { day: string; minutes: number; length: number }, base: EventDraft): When {
  if ("minutes" in w) { const start = at(w.day, w.minutes); return { allDay: false, start, end: start + w.length * 60_000, startDate: null, endDate: null }; }
  const start = at(w.day, minutesOf(base.start));
  const days = w.days ?? Math.max(1, Math.round((Date.parse(base.endDate!) - Date.parse(base.startDate!)) / 86_400_000));
  return { allDay: true, start, end: start + (base.end - base.start), startDate: w.day, endDate: addDays(w.day, days) };
}

/** The parts of "when" picked by hand. `whole`: a last day was picked too, so nothing is left to the line. */
export type HandWhen = { day?: string; time?: { minutes: number; length: number } | "none"; whole?: When };
/** Lays what was picked by hand over what the line says. */
export function withHand(w: When, hand: HandWhen): When {
  if (hand.whole) return hand.whole;
  const day = hand.day ?? (w.allDay ? w.startDate! : dayOf(w.start));
  const length = Math.max(1, Math.round((w.end - w.start) / 60_000));
  const time = hand.time ?? (w.allDay ? "none" : { minutes: minutesOf(w.start), length });
  if (time !== "none") { const start = at(day, time.minutes); return { allDay: false, start, end: start + time.length * 60_000, startDate: null, endDate: null }; }
  const start = at(day, minutesOf(w.start));
  return { allDay: true, start, end: start + length * 60_000, startDate: day, endDate: addDays(day, w.allDay ? daysBetween(w.startDate!, w.endDate!) : Math.max(1, daysBetween(dayOf(w.start), dayOf(w.end - 1)) + 1)) };
}

/** "3", "3:15pm" or "3-4:30" typed into the time list. */
export function readTime(text: string, usual: number): { minutes: number; length: number } | null {
  const q = parseQuickEvent(`x at ${text.trim().replace(/^at\s+/i, "")}`, { today: "2026-01-01", nowMinutes: 0, defaultMinutes: usual });
  return q.minutes === null ? null : { minutes: q.minutes, length: q.length };
}
