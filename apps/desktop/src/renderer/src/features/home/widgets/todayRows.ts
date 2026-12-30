import { endOfDay } from "date-fns";
import type { CalendarEvent, ScheduledSend, ThreadListItem } from "@flint/core";
import { formatParticipants } from "../../../lib/format";
import { dayOf, isBar, isOn } from "../../calendar/dates";

export type TodayRow =
  | { key: string; kind: "back"; at: number; subject: string; threadId: number }
  | { key: string; kind: "sends"; at: number; subject: string; to: string }
  | { key: string; kind: "event"; at: number; subject: string; allDay: boolean; place: string; eventId: string };

/** What is left of today on the calendar, all-day events first. */
export function eventRows(events: readonly CalendarEvent[], now: number): Extract<TodayRow, { kind: "event" }>[] {
  return events
    .filter((e) => isOn(e, dayOf(now)) && (e.allDay || e.end > now) && e.yourResponse !== "declined" && e.status !== "cancelled")
    .map((e) => ({ key: `e${e.id}`, kind: "event" as const, at: isBar(e) ? 0 : e.start, subject: e.title, allDay: isBar(e), place: e.location ?? e.conference?.label ?? "", eventId: e.id }))
    .sort((a, b) => a.at - b.at);
}

/**
 * What happens later today, in time order: events, snoozed conversations coming back and pending sends going out.
 * Approval-held sends are left to "Waiting for your OK".
 */
export function todayRows(snoozed: readonly ThreadListItem[], scheduled: readonly ScheduledSend[], now: number, events: readonly CalendarEvent[] = []): TodayRow[] {
  const end = endOfDay(now).getTime();
  const back: TodayRow[] = snoozed
    .filter((t) => t.snoozedUntil !== null && t.snoozedUntil <= end)
    .map((t) => ({ key: `t${t.id}`, kind: "back", at: t.snoozedUntil!, subject: t.subject, threadId: t.id }));
  const sends: TodayRow[] = scheduled
    .filter((s) => s.status === "pending" && s.sendAt <= end)
    .map((s) => ({ key: `s${s.id}`, kind: "sends", at: s.sendAt, subject: s.subject, to: formatParticipants(s.to, 2) }));
  return [...eventRows(events, now), ...back, ...sends].sort((a, b) => a.at - b.at);
}
