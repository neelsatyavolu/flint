import { parseQuickEvent } from "@flint/core/calendar/quickAdd";
import type { EventDraft } from "./calendarStore";
import { addDays, at, dayOf, minutesOf, whenText } from "./dates";
import { isValidEmail } from "../compose/recipients";

/** What typing "Lunch with Ana tomorrow 12:30 at Tartine" would fill in, or null when it is only a title. */
export function readQuick(text: string, defaultMinutes: number, now = Date.now()): { patch: Partial<EventDraft>; summary: string } | null {
  const q = parseQuickEvent(text, { today: dayOf(now), nowMinutes: minutesOf(now), defaultMinutes });
  if (!q.dated || !q.title.trim()) return null;
  const allDay = q.minutes === null;
  const start = at(q.date, q.minutes ?? 540);
  const when = { allDay, start, end: start + q.length * 60_000, startDate: allDay ? q.date : null, endDate: allDay ? addDays(q.date, q.days) : null };
  const guests = q.guests.filter(isValidEmail).map((address) => ({ address, name: "", optional: false }));
  return {
    patch: { title: q.title, ...when, ...(q.rrule ? { rrule: q.rrule } : {}), ...(q.location ? { location: q.location } : {}), ...(guests.length ? { guests } : {}), ...(q.alerts ? { alerts: q.alerts } : {}), ...(q.meet ? { meet: true } : {}) },
    summary: [whenText(when, dayOf(now)), q.location, q.rrule ? "repeats" : "", guests.length ? `${guests.length} ${guests.length === 1 ? "guest" : "guests"}` : "", q.meet ? "Meet" : ""].filter(Boolean).join(" · "),
  };
}
