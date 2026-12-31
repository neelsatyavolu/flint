// Google Calendar as a source of events: every calendar of an account, with writes. RSVPs that start from a mail use google.ts.
import { randomUUID } from "node:crypto";
import { htmlToText } from "../sanitize/htmlToText";
import { FlintError, type RsvpResponse } from "../types";
import { cleanDescription, findConference } from "./conference";
import { client, isScopeMissing, type ApiEvent, type Attendee, type CalendarFetch } from "./google";
import { movedStart, movedWhen, plainOccurrence, startWall, touchesTime, type When } from "./moves";
import { summarizeRecurrence } from "./recurrence";
import { shiftRule, splitRule } from "./rules";
import { responseOf, type CalendarSource, type EventRef, type RemoteCalendar, type RemoteEvent } from "./source";
import type { CalendarEvent, CalendarEventInput, CalendarEventPatch } from "./types";
import { wallToEpoch } from "./zones";

const API = "https://www.googleapis.com/calendar/v3";
const PAGE = "2500";
const MAX_PAGES = 8;
const DEFAULT_COLOR = "#4285f4";

type Moment = { date?: string; dateTime?: string; timeZone?: string };
type FullEvent = Omit<ApiEvent, "start" | "end" | "originalStartTime"> & {
  start?: Moment; end?: Moment; originalStartTime?: Moment; description?: string; location?: string; hangoutLink?: string; eventType?: string; locked?: boolean;
  organizer?: { email?: string; displayName?: string; self?: boolean }; guestsCanModify?: boolean; visibility?: string; colorId?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  reminders?: { useDefault?: boolean; overrides?: { method?: string; minutes?: number }[] };
};
type ListEntry = { id?: string; summary?: string; summaryOverride?: string; backgroundColor?: string; accessRole?: string; primary?: boolean; deleted?: boolean; selected?: boolean; conferenceProperties?: { allowedConferenceSolutionTypes?: string[] } };
type GoogleRef = Extract<EventRef, { kind: "google" }>;

const ms = (t: Moment | undefined): number => Date.parse(t?.dateTime ?? `${t?.date ?? ""}T00:00:00Z`);
const ruleOf = (e: FullEvent | undefined): string | null => e?.recurrence?.find((r) => /^RRULE:/i.test(r))?.slice(6) ?? null;
const whenOf = (e: FullEvent): When => ({
  start: ms(e.start), end: ms(e.end), allDay: Boolean(e.start?.date), startDate: e.start?.date ?? null, endDate: e.end?.date ?? null, timeZone: e.start?.date ? null : e.start?.timeZone ?? null,
});
const plain = (html: string | undefined): string => (html && /<[a-z/][^>]*>/i.test(html) ? htmlToText(html) : html ?? "");

/** `series` is the repeating event an occurrence belongs to, when the list had it. */
export function fromGoogle(e: FullEvent, series: FullEvent | undefined, writable: boolean): RemoteEvent | null {
  const when = whenOf(e);
  if (!e.id || e.status === "cancelled" || e.eventType === "workingLocation" || Number.isNaN(when.start) || Number.isNaN(when.end)) return null;
  const people = (e.attendees ?? []).filter((a) => a.email && !a.resource);
  const self = people.find((a) => a.self);
  const description = plain(e.description);
  const entry = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri ?? e.hangoutLink ?? null;
  const conference = findConference({ googleConference: entry, location: e.location ?? null, description });
  const rrule = ruleOf(e) ?? ruleOf(series);
  const base = series ? whenOf(series) : when;
  // Google leaves `self` out when it is false.
  const own = !e.organizer || e.organizer.self === true;
  const location = e.location?.trim() && e.location.trim() !== conference?.url ? e.location.trim() : null;
  return {
    key: e.id, ref: { kind: "google", id: e.id, seriesId: e.recurringEventId ?? null, originalStart: e.originalStartTime ? ms(e.originalStartTime) : when.start },
    uid: e.iCalUID ?? e.id, title: e.summary?.trim() || "(No title)", ...when, location, description: cleanDescription(description, conference?.url), conference,
    guests: people.map((a) => ({ name: a.displayName ?? "", address: a.email!.toLowerCase(), response: responseOf(a.responseStatus), optional: a.optional === true, isYou: a.self === true, isOrganizer: a.organizer === true })),
    organizer: e.organizer?.email ? { name: e.organizer.displayName ?? "", address: e.organizer.email } : null,
    // The organizer is listed as a guest of their own event; that is not an invitation to answer.
    yourResponse: self && !self.organizer ? responseOf(self.responseStatus) : null,
    status: e.status === "tentative" ? "tentative" : "confirmed", busy: e.transparency !== "transparent",
    repeats: Boolean(e.recurringEventId || rrule), rrule, repeatText: rrule ? summarizeRecurrence(rrule, startWall(base), base.timeZone) : null,
    alerts: e.reminders?.useDefault === false ? (e.reminders.overrides ?? []).filter((r) => r.method === "popup").map((r) => r.minutes ?? 0) : null,
    editable: writable && !e.locked && e.eventType !== "birthday" && (own || e.guestsCanModify === true), link: e.htmlLink ?? null,
  };
}

const moments = (w: When): { start: Moment; end: Moment } => (w.allDay
  ? { start: { date: w.startDate! }, end: { date: w.endDate! } }
  : { start: { dateTime: new Date(w.start).toISOString(), timeZone: w.timeZone ?? "UTC" }, end: { dateTime: new Date(w.end).toISOString(), timeZone: w.timeZone ?? "UTC" } });

/** The parts of a patch Google takes as they are. Guests keep the answers they already gave. */
function bodyFrom(patch: CalendarEventPatch, current: Attendee[] = []): Record<string, unknown> {
  const known = new Map(current.map((a) => [a.email?.toLowerCase(), a]));
  const guests = patch.guests?.map((g) => ({ ...known.get(g.address.toLowerCase()), email: g.address, ...(g.name ? { displayName: g.name } : {}), optional: g.optional }));
  // Rooms and the user's own entry are not in the editor's list, so they are carried over.
  const extra = current.filter((a) => a.resource || (a.self && !guests?.some((g) => g.email.toLowerCase() === a.email?.toLowerCase())));
  return {
    ...(patch.title !== undefined ? { summary: patch.title } : {}),
    ...(patch.location !== undefined ? { location: patch.location } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.busy !== undefined ? { transparency: patch.busy ? "opaque" : "transparent" } : {}),
    ...(guests ? { attendees: guests.length ? [...extra, ...guests] : extra.filter((a) => a.resource) } : {}),
    ...(patch.alerts !== undefined ? { reminders: patch.alerts === null ? { useDefault: true } : { useDefault: false, overrides: patch.alerts.slice(0, 5).map((minutes) => ({ method: "popup", minutes })) } } : {}),
    ...(patch.meet === true ? { conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } } } : patch.meet === false ? { conferenceData: null } : {}),
  };
}

/** What a single occurrence can have of its own, and what stands for "none". */
const OWN = [["summary", ""], ["location", ""], ["description", ""], ["attendees", []], ["reminders", { useDefault: true }], ["transparency", "opaque"], ["visibility", "default"], ["colorId", null]] as const;
const STAMP = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/;
const stampOf = (at: number, allDay: boolean): string => {
  const iso = new Date(at).toISOString().replace(/[-:]|\.\d{3}/g, "");
  return allDay ? iso.slice(0, 8) : iso;
};

/** The added and skipped days of a series that pass `keep`, at their new time when the series moved. */
function datesOf(series: FullEvent, keep: (at: number) => boolean, moved?: { base: When; next: When }): string[] {
  return (series.recurrence ?? []).filter((line) => !/^RRULE:/i.test(line)).flatMap((line) => {
    const m = /^(RDATE|EXDATE)([^:]*):(.*)$/i.exec(line);
    if (!m) return [line];
    const zone = /TZID="?([^;"]+)/i.exec(m[2]!)?.[1] ?? series.start?.timeZone ?? "UTC";
    const days = m[3]!.split(",").map((text) => {
      const [, year, month, day, hour, minute, second, utc] = STAMP.exec(text) ?? [];
      return { text, at: year ? wallToEpoch({ year: +year, month: +month!, day: +day!, hour: +(hour ?? 0), minute: +(minute ?? 0), second: +(second ?? 0) }, utc || !hour ? "UTC" : zone) : null };
    });
    if (days.some((d) => d.at === null)) return [line];
    const kept = days.filter((d) => keep(d.at!));
    if (!kept.length) return [];
    if (!moved) return [`${m[1]}${m[2]}:${kept.map((d) => d.text).join(",")}`];
    const { allDay } = moved.next;
    return [`${m[1]}${allDay ? ";VALUE=DATE" : ""}:${kept.map((d) => stampOf(movedStart(d.at!, moved.base, moved.next, ruleOf(series)), allDay)).join(",")}`];
  });
}

export type GoogleSourceOptions = { id: string; name: string; fetch: CalendarFetch; token: () => Promise<string>; /** The account may list only its main calendar. */ onLimited?: () => void };

export function googleSource(o: GoogleSourceOptions): CalendarSource {
  const call = async (method: string, path: string, params?: Record<string, string>, body?: unknown, extra?: Record<string, string>) => {
    const res = await client(o.fetch, await o.token(), API).call(method, path, params, body, extra);
    if (res.status === 412) throw new FlintError("conflict", "This event changed somewhere else a moment ago. Try again.");
    return res.data;
  };
  const at = (calendar: string, id?: string): string => `/calendars/${encodeURIComponent(calendar)}/events${id ? `/${encodeURIComponent(id)}` : ""}`;
  const pages = async (path: string, params: Record<string, string>): Promise<unknown[]> => {
    const items: unknown[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = (await call("GET", path, { ...params, ...(pageToken ? { pageToken } : {}) })) as { items?: unknown[]; nextPageToken?: string };
      items.push(...(body.items ?? []));
      pageToken = body.nextPageToken;
      if (!pageToken) break;
    }
    return items;
  };
  const get = async (calendar: string, id: string): Promise<FullEvent> => (await call("GET", at(calendar, id))) as FullEvent;
  const tell = (notify: boolean): Record<string, string> => ({ sendUpdates: notify ? "all" : "none", conferenceDataVersion: "1" });
  const patchOf = async (calendar: string, e: FullEvent, body: unknown, notify: boolean): Promise<void> => {
    await call("PATCH", at(calendar, e.id), tell(notify), body, e.etag ? { "if-match": e.etag } : undefined);
  };
  const seriesAt = async (calendar: string, ref: GoogleRef): Promise<{ series: FullEvent; rule: string; when: When }> => {
    const series = await get(calendar, ref.seriesId!);
    return { series, rule: ruleOf(series) ?? "FREQ=DAILY;COUNT=1", when: whenOf(series) };
  };
  /** The later occurrences of a series that were cancelled or changed on their own. A new series has to be given them again. */
  const exceptionsFrom = async (calendar: string, series: FullEvent, first: number): Promise<{ cancelled: number[]; changed: { at: number; own: Record<string, unknown> }[] }> => {
    const length = ms(series.end) - ms(series.start);
    const all = ((await pages(`${at(calendar, series.id)}/instances`, { maxResults: PAGE, showDeleted: "true" })) as FullEvent[])
      .flatMap((e) => (e.originalStartTime && ms(e.originalStartTime) >= first ? [{ at: ms(e.originalStartTime), e }] : []));
    /** What is different about it, compared with the rest of the series. */
    const own = ({ at: was, e }: { at: number; e: FullEvent }): Record<string, unknown> => ({
      ...(ms(e.start) !== was || ms(e.end) - ms(e.start) !== length ? { start: e.start, end: e.end } : {}),
      ...Object.fromEntries(OWN.filter(([f, none]) => JSON.stringify(e[f] ?? none) !== JSON.stringify(series[f] ?? none)).map(([f, none]) => [f, e[f] ?? none])),
    });
    return { cancelled: all.filter((x) => x.e.status === "cancelled").map((x) => x.at), changed: all.filter((x) => x.e.status !== "cancelled").map((x) => ({ at: x.at, own: own(x) })).filter((x) => Object.keys(x.own).length > 0) };
  };
  const withRule = (series: FullEvent, rule: string, keep: (at: number) => boolean = () => true, moved?: { base: When; next: When }): string[] => [`RRULE:${rule}`, ...datesOf(series, keep, moved)];

  return {
    id: o.id, name: o.name, provider: "google",

    async calendars() {
      let list: ListEntry[];
      try {
        list = (await pages("/users/me/calendarList", { maxResults: "250" })) as ListEntry[];
      } catch (error) {
        if (!isScopeMissing(error)) throw error;
        // Signed in before Penfold asked to see the list. The main calendar still works with what was granted.
        o.onLimited?.();
        return [{ key: "primary", kind: "events", name: o.name, color: DEFAULT_COLOR, writable: true, canInvite: true, canMeet: true, isPrimary: true, version: null }];
      }
      return list.filter((c) => c.id && !c.deleted).map((c): RemoteCalendar => {
        const writable = c.accessRole === "owner" || c.accessRole === "writer";
        return {
          // "primary" keeps the main calendar's id the same with and without the list.
          key: c.primary ? "primary" : c.id!, kind: "events", name: c.summaryOverride || c.summary || c.id!, color: c.backgroundColor ?? DEFAULT_COLOR, writable, canInvite: writable,
          canMeet: writable && (c.conferenceProperties?.allowedConferenceSolutionTypes ?? ["hangoutsMeet"]).includes("hangoutsMeet"), isPrimary: c.primary === true, version: null,
          startHidden: c.selected === false && !c.primary,
        };
      }).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
    },

    async events(calendar, from, to) {
      const range = { timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), maxResults: PAGE, showDeleted: "false" };
      // Occurrences come without their rule. A second read of the unexpanded list has it.
      const [items, whole] = await Promise.all([pages(at(calendar), { ...range, singleEvents: "true" }), pages(at(calendar), { ...range, singleEvents: "false" })]) as [FullEvent[], FullEvent[]];
      const series = new Map(whole.filter((e) => e.recurrence).map((e) => [e.id, e]));
      return items.flatMap((e) => fromGoogle(e, series.get(e.recurringEventId), true) ?? []);
    },

    async create(calendar, input, notify) {
      await call("POST", at(calendar), tell(notify), createBody(input));
    },

    async update(calendar, event, ref, patch, { scope, notify }) {
      const g = ref as GoogleRef;
      const fields = (e: FullEvent) => bodyFrom(patch, e.attendees);
      if (!g.seriesId || scope === "this") {
        const e = await get(calendar, g.id);
        const rule = patch.rrule !== undefined && !g.seriesId ? { recurrence: patch.rrule ? [`RRULE:${patch.rrule}`] : [] } : {};
        return patchOf(calendar, e, { ...fields(e), ...rule, ...(touchesTime(patch) ? moments(movedWhen(whenOf(e), event, patch)) : {}) }, notify);
      }
      const { series, rule, when } = await seriesAt(calendar, g);
      const timing = (base: When, was: string, keep?: (at: number) => boolean) => {
        const next = touchesTime(patch) ? movedWhen(base, event, patch) : base;
        const recurrence = patch.rrule === undefined ? withRule(series, shiftRule(was, startWall(base), startWall(next)), keep, { base, next }) : patch.rrule ? withRule(series, patch.rrule, keep, { base, next }) : [];
        return { next, body: { ...moments(next), recurrence } };
      };
      if (scope === "all" || g.originalStart <= when.start) return patchOf(calendar, series, { ...fields(series), ...timing(when, rule).body }, notify);
      // From here on: end the old series just before, then start a new one with the change.
      const cut = splitRule(rule, { start: startWall(when), zone: when.timeZone ?? "UTC", allDay: when.allDay }, g.originalStart);
      const { id: _id, iCalUID: _uid, etag: _etag, htmlLink: _link, status: _status, organizer: _org, recurringEventId: _r, originalStartTime: _o, ...copy } = series;
      // Not the times of the one that was edited: it may have been moved on its own.
      const base = plainOccurrence(when, g.originalStart);
      const { next, body } = timing(base, cut.after, (at) => at >= g.originalStart);
      const { cancelled, changed } = body.recurrence.length ? await exceptionsFrom(calendar, series, g.originalStart) : { cancelled: [], changed: [] };
      const stamp = (was: number): string => stampOf(movedStart(was, base, next, rule), next.allDay);
      const skips = cancelled.map((was) => `EXDATE${next.allDay ? ";VALUE=DATE" : ""}:${stamp(was)}`);
      const made = (await call("POST", at(calendar), tell(notify), { ...copy, ...fields(series), ...body, recurrence: [...body.recurrence, ...skips] })) as FullEvent;
      try {
        await patchOf(calendar, series, { recurrence: withRule(series, cut.before, (at) => at < g.originalStart) }, false);
      } catch (error) {
        // If the old series still runs on, the new one would double every meeting. When that can't be read, both stay: better twice than gone.
        const now = made.id ? await get(calendar, g.seriesId).catch(() => null) : null;
        const refused = error instanceof FlintError && error.code === "conflict";
        if (made.id && (refused || (now && ruleOf(now) === rule))) await call("DELETE", at(calendar, made.id), { sendUpdates: notify ? "all" : "none" });
        throw error;
      }
      // An occurrence with its own guests also gets the people added now, and loses the ones taken off.
      const before = series.attendees ?? [];
      const now = (fields(series)["attendees"] as Attendee[] | undefined) ?? before;
      const has = (list: Attendee[], a: Attendee): boolean => list.some((b) => b.email?.toLowerCase() === a.email?.toLowerCase());
      const guestsFor = (own: Attendee[]): Attendee[] => [...own.filter((a) => has(now, a) || !has(before, a)), ...now.filter((a) => !has(before, a) && !has(own, a))];
      const kept = await Promise.allSettled(changed.map(({ at: was, own: all }) => {
        // The edited one takes the change; what the change leaves alone stays its own.
        const edited = new Set(was === g.originalStart ? [...Object.keys(fields(series)), ...(touchesTime(patch) ? ["start", "end"] : [])] : []);
        const own = Object.fromEntries(Object.entries(all).filter(([k]) => !edited.has(k)));
        return Object.keys(own).length === 0 ? undefined : call("PATCH", at(calendar, `${made.id}_${stamp(was)}`), tell(false),
        { ...own, ...(own["attendees"] ? { attendees: guestsFor(own["attendees"] as Attendee[]) } : {}) });
      }));
      const lost = kept.filter((k) => k.status === "rejected").length;
      if (lost) throw new FlintError("network", `The change is saved, but ${lost === 1 ? "one later event that was" : `${lost} later events that were`} different went back to the usual time and name.`);
    },

    async remove(calendar, _event, ref, { scope, notify }) {
      const g = ref as GoogleRef;
      const params = { sendUpdates: notify ? "all" : "none" };
      if (!g.seriesId || scope === "this") return void (await call("DELETE", at(calendar, g.id), params));
      const { series, rule, when } = await seriesAt(calendar, g);
      if (scope === "all" || g.originalStart <= when.start) return void (await call("DELETE", at(calendar, g.seriesId), params));
      const cut = splitRule(rule, { start: startWall(when), zone: when.timeZone ?? "UTC", allDay: when.allDay }, g.originalStart);
      await patchOf(calendar, series, { recurrence: withRule(series, cut.before, (at) => at < g.originalStart) }, notify);
    },

    async respond(calendar, _event, ref, response: RsvpResponse, scope) {
      const g = ref as GoogleRef;
      const e = await get(calendar, scope === "this" ? g.id : g.seriesId ?? g.id);
      if (!e.attendees?.some((a) => a.self)) throw new FlintError("not_found", "You aren't a guest at this event.");
      await patchOf(calendar, e, { attendees: e.attendees.map((a) => (a.self ? { ...a, responseStatus: response } : a)) }, true);
    },
  };
}

function createBody(input: CalendarEventInput): Record<string, unknown> {
  const when: When = { start: input.start, end: input.end, allDay: input.allDay, startDate: input.startDate, endDate: input.endDate, timeZone: input.timeZone };
  const { meet, ...rest } = input;
  return { ...bodyFrom({ ...rest, ...(meet ? { meet } : {}) }), ...moments(when), ...(input.rrule ? { recurrence: [`RRULE:${input.rrule}`] } : {}) };
}
