import type { CalendarEvent, CalendarSettings, MenuBarItem } from "./types";

// What the menu bar says and when an event alerts. Pure, so it can be tested without a menu bar.
const MIN = 60_000;
const TITLE_MAX = 26;
/** An alert missed by more than this (the Mac slept) is not worth showing. */
const LATE_MS = 10 * MIN;
/** The menu bar names an event this long before it starts. */
const AHEAD_MS = 12 * 3_600_000;

const going = (e: CalendarEvent): boolean => e.status !== "cancelled" && e.yourResponse !== "declined";
const timed = (events: CalendarEvent[]): CalendarEvent[] => events.filter((e) => !e.allDay && going(e)).sort((a, b) => a.start - b.start || a.end - b.end);
export const isMeeting = (e: CalendarEvent): boolean => e.conference !== null || e.guests.some((g) => !g.isYou);

/** The event on now, or the next one today: one about to start wins over one that is nearly over. */
export function currentEvent(events: CalendarEvent[], now: number): CalendarEvent | null {
  const list = timed(events).filter((e) => e.end > now && e.start < now + AHEAD_MS);
  const next = list.find((e) => e.start > now);
  const on = list.filter((e) => e.start <= now).at(-1);
  return on && !(next && next.start - now <= 10 * MIN) ? on : next ?? null;
}
/** The call to join: one on now or starting within 15 minutes, else the next one today. */
export function meetingToJoin(events: CalendarEvent[], now: number): CalendarEvent | null {
  const calls = timed(events).filter((e) => e.conference?.url && e.end > now);
  return calls.filter((e) => e.start <= now + 15 * MIN).at(-1) ?? calls[0] ?? null;
}

export function until(e: CalendarEvent, now: number): string {
  const span = (ms: number): string => { const m = Math.max(1, Math.ceil(ms / MIN)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
  return e.start > now ? `in ${span(e.start - now)}` : `${span(e.end - now)} left`;
}
const short = (t: string): string => (t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t);
function weekNumber(d: Date): number {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 4 - (d.getDay() || 7));
  return Math.ceil(((t.getTime() - new Date(t.getFullYear(), 0, 1).getTime()) / 86_400_000 + 1) / 7);
}

/** The words beside the icon, in the user's order. */
export function menuBarText(events: CalendarEvent[], settings: Pick<CalendarSettings, "menuBarItems" | "zones">, now: number): string {
  const d = new Date(now);
  const event = currentEvent(events, now);
  const fmt = (o: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(undefined, o).format(now);
  const endOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  const year = new Date(d.getFullYear(), 0, 1).getTime();
  const left = timed(events).filter((e) => e.start > now && e.start < endOfDay).length;
  const say: Record<MenuBarItem, () => string> = {
    icon: () => "",
    date: () => fmt({ weekday: "short", day: "numeric", month: "short" }),
    event: () => (event ? short(event.title) : ""),
    countdown: () => (event ? until(event, now) : ""),
    left: () => (left ? `${left} left` : ""),
    week: () => `W${weekNumber(d)}`,
    time: () => fmt({ hour: "numeric", minute: "2-digit" }),
    clock: () => (settings.zones[0] ? `${settings.zones[0].split("/").at(-1)!.replaceAll("_", " ")} ${fmt({ hour: "numeric", minute: "2-digit", timeZone: settings.zones[0] })}` : ""),
    day: () => `Day ${Math.floor(((d.getHours() * 60 + d.getMinutes()) / 1440) * 100)}%`,
    year: () => `Year ${Math.floor(((now - year) / (new Date(d.getFullYear() + 1, 0, 1).getTime() - year)) * 100)}%`,
  };
  return settings.menuBarItems.map((i) => say[i]()).filter(Boolean).join("  ");
}

export type Alert = { key: string; at: number; event: CalendarEvent };
/** Every alert from a little before `now` on. An event's own alerts win over the usual ones; an all-day event has only its own. */
export function alertsFor(events: CalendarEvent[], settings: Pick<CalendarSettings, "alertStyle" | "alertMinutes" | "alertMeetingsOnly">, now: number): Alert[] {
  if (settings.alertStyle === "off") return [];
  return events.filter((e) => going(e) && e.end > now && e.yourResponse !== "needs-action" && (e.alerts?.length || (!e.allDay && (!settings.alertMeetingsOnly || isMeeting(e)))))
    .flatMap((event) => [...new Set(event.alerts ?? settings.alertMinutes)].map((m) => ({ key: `${event.id}|${event.start}|${m}`, at: event.start - m * MIN, event })))
    .filter((a) => a.at > now - LATE_MS)
    .sort((a, b) => a.at - b.at);
}
