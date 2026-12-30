import type { CalendarEvent, CalendarSettings } from "@flint/core";
import { addDays } from "@flint/core/calendar/days";

// Days are "yyyy-MM-dd" strings in local time, so nothing here can slip a day at midnight or when the clocks change.
export { addDays };
const pad = (n: number): string => String(n).padStart(2, "0");
export const dayOf = (at: number | Date): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const parts = (day: string): [number, number, number] => day.split("-").map(Number) as [number, number, number];
/** Epoch ms of a local day at some minutes past midnight. */
export const at = (day: string, minutes = 0): number => {
  const [y, m, d] = parts(day);
  return new Date(y, m - 1, d, 0, minutes).getTime();
};
export const dateOf = (day: string): Date => new Date(at(day));
export const minutesOf = (ms: number): number => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
export const range = (from: string, count: number): string[] => Array.from({ length: count }, (_, i) => addDays(from, i));

/** 0 is Sunday. */
export function firstWeekday(setting: CalendarSettings["weekStart"]): number {
  if (setting !== "system") return { sunday: 0, monday: 1, saturday: 6 }[setting];
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7) % 7;
}
export const weekOf = (day: string, first: number): string => addDays(day, -((dateOf(day).getDay() - first + 7) % 7));
/** The weeks a month touches, as their first days. */
export function weeksOf(day: string, first: number): string[] {
  const start = weekOf(`${day.slice(0, 8)}01`, first);
  const [y, m] = parts(day);
  const last = `${day.slice(0, 8)}${pad(new Date(y, m, 0).getDate())}`;
  return range(start, Math.floor(daysBetween(start, last) / 7) * 7 + 1).filter((_, i) => i % 7 === 0);
}
export function addMonths(day: string, by: number): string {
  const [y, m, d] = parts(day);
  const last = new Date(y, m + by, 0).getDate();
  return dayOf(new Date(y, m - 1 + by, Math.min(d, last)));
}
export function weekNumber(day: string): number {
  const d = dateOf(day);
  d.setDate(d.getDate() + 4 - (d.getDay() || 7));
  return Math.ceil(((d.getTime() - new Date(d.getFullYear(), 0, 1).getTime()) / 86_400_000 + 1) / 7);
}

/** First and last day an event is on. One that ends at midnight is not on the next day. */
export function daysOf(e: Pick<CalendarEvent, "allDay" | "startDate" | "endDate" | "start" | "end">): [string, string] {
  if (e.allDay) return [e.startDate!, addDays(e.endDate!, -1)];
  return [dayOf(e.start), dayOf(Math.max(e.start, e.end - 1))];
}
export const isOn = (e: CalendarEvent, day: string): boolean => { const [a, b] = daysOf(e); return a <= day && day <= b; };
/** Drawn as a bar over the days instead of a block of hours. */
export const isBar = (e: CalendarEvent): boolean => e.allDay || e.end - e.start >= 86_400_000;

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, o);
const TIME = fmt({ hour: "numeric", minute: "2-digit" });
const HOUR = fmt({ hour: "numeric" });
/** "9 AM", "9:30 AM". */
export const timeText = (ms: number): string => (minutesOf(ms) % 60 === 0 ? HOUR : TIME).format(ms);
export const spanText = (a: number, b: number): string => {
  const [x, y] = [timeText(a), timeText(b)];
  const half = /\s?[AP]M$/i;
  const tail = half.exec(y)?.[0];
  return tail && x.endsWith(tail) ? `${x.replace(half, "")} – ${y}` : `${x} – ${y}`;
};
export const dayText = (day: string, o: Intl.DateTimeFormatOptions = { weekday: "long", month: "long", day: "numeric" }): string => fmt(o).format(dateOf(day));
export function relativeDay(day: string, today: string): string {
  const n = daysBetween(today, day);
  return n === 0 ? "Today" : n === 1 ? "Tomorrow" : n === -1 ? "Yesterday" : dayText(day, { weekday: "long", month: "short", day: "numeric", ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
}
export function whenText(e: Pick<CalendarEvent, "allDay" | "startDate" | "endDate" | "start" | "end">, today: string): string {
  const [a, b] = daysOf(e);
  const short: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (e.allDay) return a === b ? `${relativeDay(a, today)}, all day` : `${dayText(a, short)} – ${dayText(b, short)}`;
  if (a === b) return `${relativeDay(a, today)}, ${spanText(e.start, e.end)}`;
  return `${dayText(a, short)}, ${timeText(e.start)} – ${dayText(b, short)}, ${timeText(e.end)}`;
}
/** "in 5 min", "in 2 h", "now". */
export function untilText(ms: number, now: number): string {
  const min = Math.ceil((ms - now) / 60_000);
  if (min <= 0) return "now";
  if (min < 60) return `in ${min} min`;
  const h = Math.floor(min / 60);
  return h < 24 ? `in ${h} h${min % 60 && h < 6 ? ` ${min % 60} min` : ""}` : `in ${Math.round(h / 24)} d`;
}
export const lengthText = (minutes: number): string => {
  const h = Math.floor(minutes / 60);
  return [h ? `${h} h` : "", minutes % 60 ? `${minutes % 60} min` : ""].filter(Boolean).join(" ") || "0 min";
};

export type Placed = { event: CalendarEvent; top: number; bottom: number; column: number; columns: number };
/** Places a day's timed events side by side where they overlap. Times are minutes past midnight. */
export function placeDay(events: CalendarEvent[], day: string, least = 20): Placed[] {
  const from = at(day);
  const list = events.filter((e) => !isBar(e) && isOn(e, day)).map((event) => {
    const top = event.start <= from ? 0 : minutesOf(event.start);
    const end = dayOf(event.end) === day ? minutesOf(event.end) : 1440;
    return { event, top, bottom: Math.max(end, top + least), column: 0, columns: 1 };
  }).sort((a, b) => a.top - b.top || b.bottom - a.bottom || a.event.id.localeCompare(b.event.id));
  let group: Placed[] = [];
  let until = -1;
  const close = () => { const n = Math.max(0, ...group.map((p) => p.column)) + 1; for (const p of group) p.columns = n; group = []; };
  for (const p of list) {
    if (p.top >= until) close();
    const taken = new Set(group.filter((o) => o.bottom > p.top).map((o) => o.column));
    while (taken.has(p.column)) p.column++;
    group.push(p);
    until = Math.max(until, p.bottom);
  }
  close();
  return list;
}

export type Lane = { event: CalendarEvent; from: number; to: number; lane: number; before: boolean; after: boolean };
/** Stacks events over a row of days: long ones first, each on the highest free line. */
export function placeRow(events: CalendarEvent[], days: string[]): Lane[] {
  const [first, last] = [days[0]!, days.at(-1)!];
  const free: number[][] = [];
  return events.flatMap((event) => {
    const [a, b] = daysOf(event);
    return a > last || b < first ? [] : [{ event, a, b, from: Math.max(0, daysBetween(first, a)), to: Math.min(days.length - 1, daysBetween(first, b)) }];
  }).sort((x, y) => Number(isBar(y.event)) - Number(isBar(x.event)) || x.from - y.from || (y.to - y.from) - (x.to - x.from) || x.event.start - y.event.start || x.event.id.localeCompare(y.event.id))
    .map(({ event, a, b, from, to }) => {
      let lane = 0;
      while (free[lane]?.some((d) => d >= from && d <= to)) lane++;
      (free[lane] ??= []).push(...Array.from({ length: to - from + 1 }, (_, i) => from + i));
      return { event, from, to, lane, before: a < first, after: b > last };
    });
}
