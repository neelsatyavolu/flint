// Calendar files to events and back: expands a stored series for a range, and makes, changes and cuts events. ical.js does the text.
import ICAL from "ical.js";
import type { Address } from "../types";
import type { ParsedInvite } from "./contracts";
import { movedStart, movedWhen, plainOccurrence, startWall, touchesTime, type When } from "./moves";
import { parseInvite } from "./parse";
import { shiftRule, splitRule, startsBetween, vtimezone } from "./rules";
import type { EventRef, RemoteEvent } from "./source";
import type { CalendarEvent, CalendarEventInput, CalendarEventPatch, EventScope } from "./types";
import { localZone, wallIn, type Wall } from "./zones";

type Comp = ICAL.Component;
type DavRef = Extract<EventRef, { kind: "caldav" }>;

const calendarOf = (ics: string): Comp => new ICAL.Component(ICAL.parse(ics.trim()) as never);
const text = (c: Comp, name: string): string => String(c.getFirstPropertyValue(name) ?? "").trim();
const overlaps = (start: number, end: number, from: number, to: number): boolean => start < to && (end > from || start >= from);
export const occurrenceKey = (at: number, allDay: boolean): string => {
  const iso = new Date(at).toISOString();
  return allDay ? iso.slice(0, 10).replaceAll("-", "") : iso.replace(/[-:]|\.\d{3}/g, "");
};

/** One VEVENT of a file as Penfold reads invitations, plus what a calendar shows on top. */
type Read = { invite: ParsedInvite; alerts: number[] | null; busy: boolean; status: RemoteEvent["status"]; recurrenceAt: number | null };

function read(cal: Comp, ev: Comp, own: readonly string[], now: number): Read | null {
  const one = new ICAL.Component("vcalendar");
  for (const z of cal.getAllSubcomponents("vtimezone")) one.addSubcomponent(new ICAL.Component(structuredClone(z.jCal)));
  one.addSubcomponent(new ICAL.Component(structuredClone(ev.jCal)));
  const invite = parseInvite(one.toString(), { ownAddresses: own, now });
  if (!invite) return null;
  const alarms = ev.getAllSubcomponents("valarm");
  const times = alarms.flatMap((a) => {
    const t = a.getFirstPropertyValue("trigger") as unknown;
    return t instanceof ICAL.Duration && t.toSeconds() <= 0 ? [Math.round(-t.toSeconds() / 60)] : [];
  });
  // No alarm says nothing, so the usual alerts apply. Apple writes ACTION:NONE when the user picked no alert.
  const alerts = times.length || alarms.some((a) => text(a, "action").toUpperCase() === "NONE") ? times : null;
  const key = invite.recurrenceId;
  const m = key ? /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d))?/.exec(key) : null;
  const status = text(ev, "status").toUpperCase();
  return {
    invite, alerts, busy: text(ev, "transp").toUpperCase() !== "TRANSPARENT", status: status === "CANCELLED" ? "cancelled" : status === "TENTATIVE" ? "tentative" : "confirmed",
    recurrenceAt: m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) : null,
  };
}

export type ReadContext = { url: string; etag: string | null; own: readonly string[]; writable: boolean; from: number; to: number; now: number };

/** Every occurrence in the file that touches the range. Moved and cancelled ones replace the ones they stand for. */
export function eventsFromIcs(ics: string, c: ReadContext): RemoteEvent[] {
  let cal: Comp;
  try { cal = calendarOf(ics); } catch { return []; }
  const all = cal.getAllSubcomponents("vevent").flatMap((ev) => read(cal, ev, c.own, c.now) ?? []);
  const master = all.find((r) => r.recurrenceAt === null);
  const changed = new Map(all.filter((r) => r.recurrenceAt !== null).map((r) => [r.recurrenceAt!, r]));
  const rule = master?.invite.recurrence ?? null;
  const emit = (r: Read, start: number, originalStart: number | null): RemoteEvent[] => {
    const { invite } = r;
    const end = start + (invite.end - invite.start);
    if (r.status === "cancelled" || !overlaps(start, end, c.from, c.to)) return [];
    const day = (at: number): string => new Date(at).toISOString().slice(0, 10);
    const organizer = invite.organizer;
    const own = !organizer || c.own.includes(organizer.address);
    const key = originalStart === null ? null : occurrenceKey(originalStart, master?.invite.allDay ?? invite.allDay);
    return [{
      key: key ? `${c.url}@${key}` : c.url, ref: { kind: "caldav", url: c.url, etag: c.etag, recurrenceId: key, originalStart: originalStart ?? start },
      uid: invite.uid, title: invite.title, start, end, allDay: invite.allDay, startDate: invite.allDay ? day(start) : null, endDate: invite.allDay ? day(end) : null, timeZone: invite.timeZone,
      location: invite.location, description: invite.description, conference: invite.conference,
      guests: invite.attendees.map((a) => ({ name: a.name, address: a.address, response: a.response, optional: a.role === "optional", isYou: a.isYou, isOrganizer: a.address === organizer?.address })),
      organizer, yourResponse: own ? null : invite.attendees.find((a) => a.isYou)?.response ?? null, status: r.status, busy: r.busy,
      repeats: rule !== null, rrule: rule?.rrule ?? null, repeatText: rule?.summary ?? null, alerts: r.alerts, editable: c.writable && own, link: null,
    }];
  };
  if (!master || !rule) return all.flatMap((r) => emit(r, r.invite.start, r.recurrenceAt));
  const m = master.invite;
  const zone = m.allDay ? "UTC" : m.timeZone ?? localZone();
  const starts = new Set([...startsBetween(rule.rrule, startWall({ ...m, timeZone: zone }), zone, m.end - m.start, c.from, c.to), ...(rule.added ?? [])]);
  const plain = [...starts].filter((s) => !rule.excluded?.includes(s) && !changed.has(s)).flatMap((s) => emit(master, s, s));
  return [...plain, ...[...changed].flatMap(([at, r]) => emit(r, r.invite.start, at))].sort((a, b) => a.start - b.start);
}

// ---------- writing ----------

const time = (w: Wall, isDate: boolean): ICAL.Time => ICAL.Time.fromData({ ...w, isDate });

function setMoment(ev: Comp, name: string, at: number, w: Pick<When, "allDay" | "timeZone">): void {
  ev.removeAllProperties(name);
  const p = new ICAL.Property(name);
  if (w.allDay) {
    p.resetType("date");
    p.setValue(time(wallIn(at, "UTC"), true));
  } else {
    const zone = w.timeZone ?? "UTC";
    const t = time(wallIn(at, zone), false);
    if (zone === "UTC") t.zone = ICAL.Timezone.utcTimezone;
    else p.setParameter("tzid", zone);
    p.setValue(t);
  }
  ev.addProperty(p);
}

function setWhen(cal: Comp, ev: Comp, w: When): void {
  ev.removeAllProperties("duration");
  setMoment(ev, "dtstart", w.start, w);
  setMoment(ev, "dtend", w.end, w);
  const zone = w.allDay ? null : w.timeZone;
  if (zone && zone !== "UTC" && !cal.getAllSubcomponents("vtimezone").some((z) => text(z, "tzid") === zone)) {
    // Zones come before the events that use them.
    const events = cal.getAllSubcomponents("vevent");
    for (const e of events) cal.removeSubcomponent(e);
    cal.addSubcomponent(vtimezone(zone, new Date(w.start).getUTCFullYear()));
    for (const e of events) cal.addSubcomponent(e);
  }
}

const setText = (ev: Comp, name: string, value: string): void => {
  if (value) ev.updatePropertyWithValue(name, value);
  else ev.removeAllProperties(name);
};
const setRule = (ev: Comp, rule: string | null): void => {
  ev.removeAllProperties("rrule");
  if (rule) ev.addPropertyWithValue("rrule", ICAL.Recur.fromString(rule));
};
const mailto = (p: ICAL.Property): string => String(p.getFirstValue() ?? "").replace(/^mailto:/i, "").toLowerCase();

function setGuests(ev: Comp, guests: CalendarEventInput["guests"], organizer: Address): void {
  const old = new Map(ev.getAllProperties("attendee").map((p) => [mailto(p), p]));
  ev.removeAllProperties("attendee");
  if (guests.length === 0) return void ev.removeAllProperties("organizer");
  if (!ev.hasProperty("organizer")) {
    const p = new ICAL.Property("organizer");
    if (organizer.name) p.setParameter("cn", organizer.name);
    p.setValue(`mailto:${organizer.address}`);
    ev.addProperty(p);
  }
  const add = (address: string, name: string, optional: boolean, partstat: string): void => {
    const known = old.get(address.toLowerCase());
    const p = known ?? new ICAL.Property("attendee");
    if (!known) {
      p.setParameter("cutype", "INDIVIDUAL");
      p.setParameter("partstat", partstat);
      if (partstat === "NEEDS-ACTION") p.setParameter("rsvp", "TRUE");
      p.setValue(`mailto:${address}`);
    }
    if (name) p.setParameter("cn", name);
    p.setParameter("role", optional ? "OPT-PARTICIPANT" : "REQ-PARTICIPANT");
    ev.addProperty(p);
  };
  add(organizer.address, organizer.name, false, "ACCEPTED");
  for (const g of guests) if (g.address.toLowerCase() !== organizer.address.toLowerCase()) add(g.address, g.name, g.optional, "NEEDS-ACTION");
}

/** Null leaves the usual alerts to apply; none at all is written the way Apple Calendar does, or it would read as null. */
function setAlerts(ev: Comp, alerts: number[] | null): void {
  for (const a of ev.getAllSubcomponents("valarm")) ev.removeSubcomponent(a);
  if (alerts?.length === 0) {
    const none = new ICAL.Component("valarm");
    none.addPropertyWithValue("action", "NONE");
    const trigger = new ICAL.Property("trigger");
    trigger.resetType("date-time");
    trigger.setValue(ICAL.Time.fromString("1976-04-01T00:55:45Z", trigger));
    none.addProperty(trigger);
    ev.addSubcomponent(none);
  }
  for (const minutes of alerts ?? []) {
    const a = new ICAL.Component("valarm");
    a.addPropertyWithValue("action", "DISPLAY");
    a.addPropertyWithValue("description", text(ev, "summary") || "Event");
    a.addPropertyWithValue("trigger", ICAL.Duration.fromSeconds(-minutes * 60));
    ev.addSubcomponent(a);
  }
}

function fill(ev: Comp, patch: CalendarEventPatch, organizer: Address): void {
  if (patch.title !== undefined) setText(ev, "summary", patch.title);
  if (patch.location !== undefined) setText(ev, "location", patch.location);
  if (patch.description !== undefined) setText(ev, "description", patch.description);
  if (patch.busy !== undefined) setText(ev, "transp", patch.busy ? "OPAQUE" : "TRANSPARENT");
  if (patch.guests !== undefined) setGuests(ev, patch.guests, organizer);
  if (patch.alerts !== undefined) setAlerts(ev, patch.alerts);
}

function stamp(ev: Comp, now: number, bump: boolean): void {
  const t = ICAL.Time.fromJSDate(new Date(now), true);
  for (const name of ["dtstamp", "last-modified"]) ev.updatePropertyWithValue(name, t);
  if (bump) ev.updatePropertyWithValue("sequence", (Number(ev.getFirstPropertyValue("sequence")) || 0) + 1);
}

export type WriteContext = { organizer: Address; now: number; newUid: () => string };

export function newIcs(input: CalendarEventInput, c: WriteContext): { uid: string; ics: string } {
  const cal = new ICAL.Component("vcalendar");
  cal.addPropertyWithValue("version", "2.0");
  cal.addPropertyWithValue("prodid", "-//Penfold//Penfold Calendar//EN");
  const ev = new ICAL.Component("vevent");
  const uid = c.newUid();
  ev.addPropertyWithValue("uid", uid);
  cal.addSubcomponent(ev);
  setWhen(cal, ev, { ...input, ...(input.allDay ? { start: Date.parse(`${input.startDate}T00:00:00Z`), end: Date.parse(`${input.endDate}T00:00:00Z`), timeZone: null } : {}) });
  setRule(ev, input.rrule);
  fill(ev, input, c.organizer);
  stamp(ev, c.now, false);
  return { uid, ics: cal.toString() };
}

const readWhen = (cal: Comp, ev: Comp, now: number): When => {
  const { invite } = read(cal, ev, [], now)!;
  return { start: invite.start, end: invite.end, allDay: invite.allDay, startDate: invite.startDate, endDate: invite.endDate, timeZone: invite.allDay ? null : invite.timeZone ?? localZone() };
};
const masterOf = (cal: Comp): Comp => cal.getAllSubcomponents("vevent").find((e) => !e.hasProperty("recurrence-id")) ?? cal.getFirstSubcomponent("vevent")!;
const overrideAt = (cal: Comp, at: number, now: number): Comp | undefined =>
  cal.getAllSubcomponents("vevent").find((e) => e.hasProperty("recurrence-id") && read(cal, e, [], now)?.recurrenceAt === at);

/** The occurrence's own VEVENT, made from the series when it has none yet. */
function ownEvent(cal: Comp, ref: DavRef, now: number): Comp {
  const known = overrideAt(cal, ref.originalStart, now);
  if (known) return known;
  const master = masterOf(cal);
  const series = readWhen(cal, master, now);
  const ev = new ICAL.Component(structuredClone(master.jCal));
  for (const name of ["rrule", "exdate", "rdate"]) ev.removeAllProperties(name);
  setMoment(ev, "recurrence-id", ref.originalStart, series);
  cal.addSubcomponent(ev);
  const start = ref.originalStart;
  setWhen(cal, ev, { ...series, start, end: start + (series.end - series.start) });
  return ev;
}

/** Replaces a master's list of days (EXDATE or RDATE). */
function setDays(master: Comp, name: "exdate" | "rdate", days: number[], w: When): void {
  master.removeAllProperties(name);
  for (const day of days) {
    const holder = new ICAL.Component("vevent");
    setMoment(holder, name, day, w);
    master.addProperty(new ICAL.Property(structuredClone(holder.getFirstProperty(name)!.jCal)));
  }
}

/**
 * Puts the skipped, added and changed occurrences of `from` (those at or after `since`) on a series that now starts at
 * `next` instead of `base`. One the new series no longer has is dropped.
 */
function carryExceptions(from: Comp, target: Comp, base: When, next: When, since: number, uid: string | null, now: number): void {
  const recurrence = read(from, masterOf(from), [], now)?.invite.recurrence;
  const changed = from.getAllSubcomponents("vevent").filter((e) => e.hasProperty("recurrence-id")).map((e) => ({ at: read(from, e, [], now)?.recurrenceAt ?? null, when: readWhen(from, e, now), json: structuredClone(e.jCal) }));
  const master = masterOf(target);
  for (const e of target.getAllSubcomponents("vevent")) if (e.hasProperty("recurrence-id")) target.removeSubcomponent(e);
  master.removeAllProperties("exdate");
  if (!master.hasProperty("rrule")) master.removeAllProperties("rdate");
  const rule = master.getFirstPropertyValue("rrule");
  if (!rule) return;
  const zone = next.allDay ? "UTC" : next.timeZone ?? "UTC";
  const was = masterOf(from).getFirstPropertyValue("rrule");
  const move = (at: number): number[] => (at < since ? [] : [movedStart(at, base, next, was ? String(was) : null)]);
  const added = (recurrence?.added ?? []).flatMap(move);
  if (recurrence?.added?.length) setDays(master, "rdate", added, next);
  const occurs = (at: number): boolean => added.includes(at) || startsBetween(String(rule), startWall(next), zone, 0, at, at + 1).includes(at);
  setDays(master, "exdate", (recurrence?.excluded ?? []).flatMap(move).filter(occurs), next);
  for (const c of changed) {
    const [to] = c.at === null ? [] : move(c.at);
    if (to === undefined || !occurs(to)) continue;
    const ev = new ICAL.Component(c.json);
    // One changed only in name or place goes to the new time with the others.
    if (c.when.start === c.at && c.when.end - c.when.start === base.end - base.start) setWhen(target, ev, plainOccurrence(next, to));
    setMoment(ev, "recurrence-id", to, next);
    if (uid) ev.updatePropertyWithValue("uid", uid);
    target.addSubcomponent(ev);
  }
}

/** Ends a series before an occurrence and forgets the changed occurrences after it. */
function cutSeries(cal: Comp, ref: DavRef, now: number): { after: string } {
  const master = masterOf(cal);
  const when = readWhen(cal, master, now);
  const rule = splitRule(String(master.getFirstPropertyValue("rrule")), { start: startWall(when), zone: when.timeZone ?? "UTC", allDay: when.allDay }, ref.originalStart);
  const added = read(cal, master, [], now)?.invite.recurrence?.added;
  setRule(master, rule.before);
  if (added?.length) setDays(master, "rdate", added.filter((at) => at < ref.originalStart), when);
  for (const e of cal.getAllSubcomponents("vevent")) if (e.hasProperty("recurrence-id") && (read(cal, e, [], now)?.recurrenceAt ?? 0) >= ref.originalStart) cal.removeSubcomponent(e);
  stamp(master, now, true);
  return { after: rule.after };
}

const isFirst = (cal: Comp, ref: DavRef, now: number): boolean => ref.originalStart <= readWhen(cal, masterOf(cal), now).start;

/** The changed file, and a second new one when "this and following" splits a series. */
export function editIcs(ics: string, event: CalendarEvent, ref: DavRef, patch: CalendarEventPatch, scope: EventScope, c: WriteContext): { ics: string; split?: { uid: string; ics: string } } {
  const cal = calendarOf(ics);
  if (ref.recurrenceId !== null && scope === "this") {
    const ev = ownEvent(cal, ref, c.now);
    if (touchesTime(patch)) setWhen(cal, ev, movedWhen(readWhen(cal, ev, c.now), event, patch));
    fill(ev, patch, c.organizer);
    stamp(ev, c.now, true);
    return { ics: cal.toString() };
  }
  const retime = (target: Comp, tev: Comp, base: When, rule: string | null): void => {
    const next = touchesTime(patch) ? movedWhen(base, event, patch) : base;
    if (touchesTime(patch)) setWhen(target, tev, next);
    if (patch.rrule !== undefined) setRule(tev, patch.rrule);
    else if (rule) setRule(tev, shiftRule(rule, startWall(base), startWall(next)));
  };
  /** The occurrence the user edited may differ from its series already. It takes the change too. */
  const editOwn = (target: Comp, at: number): void => {
    const own = overrideAt(target, at, c.now);
    if (!own) return;
    if (touchesTime(patch)) setWhen(target, own, movedWhen(readWhen(target, own, c.now), event, patch));
    fill(own, patch, c.organizer);
  };
  if (ref.recurrenceId !== null && scope === "following" && !isFirst(cal, ref, c.now)) {
    const fresh = calendarOf(ics);
    const { after } = cutSeries(cal, ref, c.now);
    const ev = masterOf(fresh);
    const uid = c.newUid();
    const series = readWhen(fresh, ev, c.now);
    ev.updatePropertyWithValue("uid", uid);
    const base = plainOccurrence(series, ref.originalStart);
    setWhen(fresh, ev, base);
    retime(fresh, ev, base, after);
    carryExceptions(calendarOf(ics), fresh, base, readWhen(fresh, ev, c.now), ref.originalStart, uid, c.now);
    editOwn(fresh, readWhen(fresh, ev, c.now).start);
    fill(ev, patch, c.organizer);
    ev.updatePropertyWithValue("sequence", 0);
    stamp(ev, c.now, false);
    return { ics: cal.toString(), split: { uid, ics: fresh.toString() } };
  }
  const master = masterOf(cal);
  const base = readWhen(cal, master, c.now);
  const rule = master.getFirstPropertyValue("rrule");
  retime(cal, master, base, rule ? String(rule) : null);
  fill(master, patch, c.organizer);
  // Skipped and changed occurrences are found by the time they had, so they move with the series.
  if (touchesTime(patch) || patch.rrule !== undefined) carryExceptions(calendarOf(ics), cal, base, readWhen(cal, master, c.now), -Infinity, null, c.now);
  if (ref.recurrenceId !== null) editOwn(cal, movedStart(ref.originalStart, base, readWhen(cal, master, c.now), rule ? String(rule) : null));
  stamp(master, c.now, true);
  return { ics: cal.toString() };
}

/** The file without the occurrence (or without it and the ones after). Null: delete the whole file. */
export function removeFromIcs(ics: string, ref: DavRef, scope: EventScope, now: number): string | null {
  const cal = calendarOf(ics);
  if (ref.recurrenceId === null || scope === "all" || (scope === "following" && isFirst(cal, ref, now))) return null;
  if (scope === "following") {
    cutSeries(cal, ref, now);
    return cal.toString();
  }
  const known = overrideAt(cal, ref.originalStart, now);
  if (known) cal.removeSubcomponent(known);
  const master = masterOf(cal);
  const holder = new ICAL.Component("vevent");
  setMoment(holder, "exdate", ref.originalStart, readWhen(cal, master, now));
  master.addProperty(new ICAL.Property(structuredClone(holder.getFirstProperty("exdate")!.jCal)));
  stamp(master, now, true);
  return cal.toString();
}

