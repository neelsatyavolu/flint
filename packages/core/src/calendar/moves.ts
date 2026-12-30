import type { CalendarEvent, CalendarEventPatch } from "./types";
import { parseRule } from "./recurrence";
import { dateOf, wallOfDate, weekday } from "./rules";
import { addDays } from "./days";
import { wallIn, wallToEpoch, type Wall } from "./zones";

export type When = Pick<CalendarEvent, "start" | "end" | "allDay" | "startDate" | "endDate" | "timeZone">;

const dayCount = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const TIME_FIELDS = ["start", "end", "allDay", "startDate", "endDate", "timeZone"] as const;

export const touchesTime = (patch: CalendarEventPatch): boolean => TIME_FIELDS.some((f) => patch[f] !== undefined);

/** The wall clock a series starts at, in the zone it repeats in. */
export const startWall = (w: When): Wall => (w.allDay ? wallOfDate(w.startDate!) : wallIn(w.start, w.timeZone ?? "UTC"));

/**
 * The times `base` gets when one of its occurrences is edited. The day moves by as many days as the occurrence did and the
 * clock time is taken over, so a change made in summer is right for the winter ones too. For a single event `base` is the
 * event itself.
 */
export function movedWhen(base: When, event: When, patch: CalendarEventPatch): When {
  const zone = patch.timeZone ?? base.timeZone ?? event.timeZone ?? "UTC";
  const to = { ...event, ...Object.fromEntries(TIME_FIELDS.filter((f) => patch[f] !== undefined).map((f) => [f, patch[f]])) } as When;
  const dayOf = (w: When): string => (w.allDay ? w.startDate! : dateOf(wallIn(w.start, zone)));
  if (to.allDay) {
    const startDate = addDays(dayOf(base), dayCount(dayOf(event), to.startDate!));
    const endDate = addDays(startDate, Math.max(1, dayCount(to.startDate!, to.endDate!)));
    return { allDay: true, startDate, endDate, start: Date.parse(`${startDate}T00:00:00Z`), end: Date.parse(`${endDate}T00:00:00Z`), timeZone: null };
  }
  const wall = wallIn(to.start, zone);
  const day = wallOfDate(addDays(dayOf(base), dayCount(dayOf(event), dateOf(wall))));
  const start = wallToEpoch({ ...wall, year: day.year, month: day.month, day: day.day }, zone);
  return { allDay: false, startDate: null, endDate: null, start, end: start + Math.max(0, to.end - to.start), timeZone: zone };
}

const utcOf = (w: Wall): number => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
const zoneOf = (w: When): string => (w.allDay ? "UTC" : w.timeZone ?? "UTC");

/**
 * Where an occurrence that started at `at` goes when its series (repeating by `rule`) moves from `base` to `next`, on the
 * wall clock. As in shiftRule, only the weekday that was moved changes: the Wednesdays of a Monday and Wednesday series
 * stay Wednesdays when its Mondays become Tuesdays, and a daily one is still on every day.
 */
export function movedStart(at: number, base: When, next: When, rule: string | null): number {
  if (at === base.start) return next.start;
  const [was, to, wall] = [startWall(base), startWall(next), wallIn(at, zoneOf(base))];
  const r = rule ? parseRule(rule) : null;
  const staysOnDay = (r?.freq === "DAILY" && r.interval === 1) || (r?.freq === "WEEKLY" && r.byday.length > 1 && weekday(wall) !== weekday(was));
  if (staysOnDay) return wallToEpoch({ ...to, year: wall.year, month: wall.month, day: wall.day }, zoneOf(next));
  return wallToEpoch(wallIn(utcOf(wall) + utcOf(to) - utcOf(was), "UTC"), zoneOf(next));
}

/** An occurrence at the time its series gives it, for one that may have been moved on its own. */
export function plainOccurrence(series: When, originalStart: number): When {
  const end = originalStart + series.end - series.start;
  const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  return { ...series, start: originalStart, end, ...(series.allDay ? { startDate: day(originalStart), endDate: day(end) } : {}) };
}
