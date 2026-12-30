import type { CalendarEvent } from "@flint/core";
import { dayOf, isOn, untilText } from "../dates";

/** One line about the day: what is on, what is next, how much is left. */
export function summary(events: CalendarEvent[], now: number): string {
  const today = dayOf(now);
  const timed = events.filter((e) => !e.allDay && isOn(e, today) && e.yourResponse !== "declined" && e.status !== "cancelled" && e.end > now).sort((a, b) => a.start - b.start);
  const on = timed.filter((e) => e.start <= now);
  const next = timed.find((e) => e.start > now);
  const left = timed.length - on.length;
  if (on.length) return next ? `${on.at(-1)!.title} now, ${left} more today.` : `${on.at(-1)!.title} now, then you're done.`;
  if (!next) return "Nothing else today.";
  return `${left === 1 ? "One event" : `${left} events`} left, next ${untilText(next.start, now)}.`;
}
