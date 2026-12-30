// Repeating-event arithmetic shared by the Google and CalDAV writers.
import ICAL from "ical.js";
import { parseRule } from "./recurrence";
import { wallIn, wallToEpoch, type Wall } from "./zones";

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const pad = (n: number, w = 2): string => String(n).padStart(w, "0");

export const dateOf = (w: Pick<Wall, "year" | "month" | "day">): string => `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
export const wallOfDate = (date: string): Wall => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return { year: y, month: m, day: d, hour: 0, minute: 0, second: 0 };
};
export const weekday = (w: Wall): number => new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay();
const icalTime = (w: Wall): ICAL.Time => ICAL.Time.fromData({ ...w, isDate: false });

const setPart = (rrule: string, key: string, value: string | null): string => {
  const parts = rrule.replace(/^RRULE:/i, "").split(";").filter((p) => p && p.split("=")[0]!.toUpperCase() !== key);
  return (value === null ? parts : [...parts, `${key}=${value}`]).join(";");
};

/** Moves the day a rule names along with the event: a weekly Tuesday event dragged to Wednesday repeats on Wednesdays. */
export function shiftRule(rrule: string, from: Wall, to: Wall): string {
  const r = parseRule(rrule);
  if (!r || dateOf(from) === dateOf(to)) return rrule;
  const [was, now] = [DAYS[weekday(from)]!, DAYS[weekday(to)]!];
  if (r.freq === "WEEKLY" && r.byday.some((d) => d.day === was)) {
    return setPart(rrule, "BYDAY", [...new Set(r.byday.map((d) => (d.day === was ? now : d.day)))].join(","));
  }
  if (r.freq === "MONTHLY" && r.byday.length === 1 && r.byday[0]!.ord !== null) {
    const nth = r.byday[0]!.ord === -1 ? -1 : Math.ceil(to.day / 7);
    return setPart(rrule, "BYDAY", `${nth === 5 ? -1 : nth}${now}`);
  }
  if (r.bymonthday.length === 1 && r.bymonthday[0] === from.day) {
    const moved = setPart(rrule, "BYMONTHDAY", String(to.day));
    return r.bymonth.length === 1 && r.bymonth[0] === from.month ? setPart(moved, "BYMONTH", String(to.month)) : moved;
  }
  return rrule;
}

/** How many occurrences start before `at` (epoch ms). */
function countBefore(rrule: string, start: Wall, zone: string, at: number): number {
  const it = ICAL.Recur.fromString(rrule.replace(/^RRULE:/i, "")).iterator(icalTime(start));
  let n = 0;
  for (; n < 20_000; n++) {
    const t = it.next();
    if (!t || wallToEpoch({ year: t.year, month: t.month, day: t.day, hour: t.hour, minute: t.minute, second: t.second }, zone) >= at) break;
  }
  return n;
}

/**
 * Cuts a series in two at an occurrence: `before` ends just ahead of it and `after` carries on from it (with what is left
 * of a COUNT). All-day series end on a date, timed ones on an instant.
 */
export function splitRule(rrule: string, series: { start: Wall; zone: string; allDay: boolean }, at: number): { before: string; after: string } {
  const r = parseRule(rrule);
  const last = new Date(at - (series.allDay ? 86_400_000 : 1000));
  const until = series.allDay ? last.toISOString().slice(0, 10).replaceAll("-", "") : last.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const before = setPart(setPart(rrule, "COUNT", null), "UNTIL", until);
  const after = r?.count ? setPart(rrule, "COUNT", String(Math.max(1, r.count - countBefore(rrule, series.start, series.zone, at)))) : rrule.replace(/^RRULE:/i, "");
  return { before, after };
}

/**
 * Every start of a series that overlaps [from, to), in order. `durationMs` lets one that began earlier count.
 * Stops after `max` steps through the rule, so a hostile rule cannot hang the app.
 */
export function startsBetween(rrule: string, start: Wall, zone: string, durationMs: number, from: number, to: number, max = 20_000): number[] {
  // UNTIL is an instant while the rule runs on wall clocks, so it is checked here instead of by the iterator.
  const end = /(?:^|;)UNTIL=(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/i.exec(rrule);
  const until = end ? Date.UTC(+end[1]!, +end[2]! - 1, +end[3]!, +end[4]!, +end[5]!, +end[6]!) : Infinity;
  let it: ICAL.RecurIterator;
  try {
    it = ICAL.Recur.fromString(end ? setPart(rrule, "UNTIL", null) : rrule.replace(/^RRULE:/i, "")).iterator(icalTime(start));
  } catch {
    return [wallToEpoch(start, zone)];
  }
  const out: number[] = [];
  for (let i = 0; i < max; i++) {
    const t = it.next();
    if (!t) break;
    const at = wallToEpoch({ year: t.year, month: t.month, day: t.day, hour: t.hour, minute: t.minute, second: t.second }, zone);
    if (at >= to || at > until) break;
    if (at + Math.max(durationMs, 1) > from) out.push(at);
  }
  return out;
}

/** A VTIMEZONE for an IANA zone, from this year's clock changes (what every calendar app writes). */
export function vtimezone(zone: string, year: number): ICAL.Component {
  const offset = (ms: number): number => {
    const w = wallIn(ms, zone);
    return Math.round((Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - ms) / 60_000);
  };
  const text = (min: number): string => `${min < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(min) / 60))}${pad(Math.abs(min) % 60)}`;
  const changes: { at: number; before: number; after: number }[] = [];
  const HOUR = 3_600_000;
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 24 * HOUR) {
    if (offset(t) === offset(t + 24 * HOUR)) continue;
    let at = t;
    while (offset(at) === offset(at + HOUR / 2)) at += HOUR / 2;
    changes.push({ at: at + HOUR / 2, before: offset(t), after: offset(t + 24 * HOUR) });
  }
  const tz = new ICAL.Component("vtimezone");
  tz.addPropertyWithValue("tzid", zone);
  const add = (name: "standard" | "daylight", start: string, from: number, to: number, rule?: string): void => {
    const c = new ICAL.Component(name);
    c.addPropertyWithValue("dtstart", ICAL.Time.fromString(start, undefined as never));
    c.addPropertyWithValue("tzoffsetfrom", ICAL.UtcOffset.fromString(text(from)));
    c.addPropertyWithValue("tzoffsetto", ICAL.UtcOffset.fromString(text(to)));
    if (rule) c.addPropertyWithValue("rrule", ICAL.Recur.fromString(rule));
    tz.addSubcomponent(c);
  };
  if (changes.length !== 2) {
    add("standard", "1970-01-01T00:00:00", offset(Date.UTC(year, 6, 1)), offset(Date.UTC(year, 6, 1)));
    return tz;
  }
  for (const c of changes) {
    // The wall clock just before the change is what DTSTART and the rule name.
    const w = new Date(c.at + c.before * 60_000);
    const day = w.getUTCDate();
    const inMonth = new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth() + 1, 0)).getUTCDate();
    const nth = day + 7 > inMonth ? -1 : Math.ceil(day / 7);
    add(c.after > c.before ? "daylight" : "standard", w.toISOString().slice(0, 19), c.before, c.after,
      `FREQ=YEARLY;BYMONTH=${w.getUTCMonth() + 1};BYDAY=${nth}${DAYS[w.getUTCDay()]!}`);
  }
  return tz;
}
