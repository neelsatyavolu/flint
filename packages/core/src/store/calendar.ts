import type { EventRef, RemoteCalendar, RemoteEvent, RemoteReminder } from "../calendar/source";
import type { CalendarEvent, CalendarInfo, CalendarReminder } from "../calendar/types";
import type { Sql } from "./sql";

export type StoredCalendar = CalendarInfo & { key: string; version: string | null; syncedFrom: number | null; syncedTo: number | null; syncedAt: number | null };
type CalRow = { id: string; source_id: string; key: string; info_json: string; hidden: number; color: string | null; version: string | null; synced_from: number | null; synced_to: number | null; synced_at: number | null };
type EventRow = { id: string; calendar_id: string; event_json: string; ref_json: string; own_alerts: string | null };
/** An event with the alerts the user gave it here. */
const EVENT = "e.*, (SELECT minutes_json FROM calendar_alerts a WHERE a.key IN (e.id, e.uid) ORDER BY a.key = e.id DESC LIMIT 1) AS own_alerts";

const toCalendar = (r: CalRow): StoredCalendar => {
  const info = JSON.parse(r.info_json) as CalendarInfo;
  return { ...info, id: r.id, sourceId: r.source_id, color: r.color ?? info.color, visible: r.hidden === 0, key: r.key, version: r.version, syncedFrom: r.synced_from, syncedTo: r.synced_to, syncedAt: r.synced_at };
};
const toEvent = (r: EventRow): CalendarEvent => ({ ...(JSON.parse(r.event_json) as CalendarEvent), id: r.id, calendarId: r.calendar_id, ...(r.own_alerts ? { alerts: JSON.parse(r.own_alerts) as number[] | null } : {}) });
const words = (e: RemoteEvent): string =>
  [e.title, e.location, e.description, e.organizer?.name, e.organizer?.address, ...e.guests.flatMap((g) => [g.name, g.address])].filter(Boolean).join("\n").toLowerCase().slice(0, 20_000);

export const calendarKey = (sourceId: string, key: string): string => `${sourceId}|${key}`;

/** Calendars and their events, as last read from Google, CalDAV and macOS. */
export class CalendarRepo {
  constructor(protected q: Sql) {}

  calendarRows(): StoredCalendar[] {
    return this.q.all<CalRow>("SELECT * FROM calendars ORDER BY source_id, sort, id").map(toCalendar);
  }

  calendarRow(id: string): StoredCalendar | null {
    const r = this.q.get<CalRow>("SELECT * FROM calendars WHERE id = ?", id);
    return r ? toCalendar(r) : null;
  }

  /** Brings one source's calendars in line with what it reported. The user's color and visibility stay. */
  saveCalendars(source: Pick<CalendarInfo, "sourceId" | "sourceName" | "provider">, list: readonly RemoteCalendar[]): void {
    const keep = new Set(list.map((c) => calendarKey(source.sourceId, c.key)));
    for (const r of this.q.all<{ id: string }>("SELECT id FROM calendars WHERE source_id = ?", source.sourceId)) if (!keep.has(r.id)) this.q.run("DELETE FROM calendars WHERE id = ?", r.id);
    list.forEach((c, sort) => {
      const { key, version: _version, startHidden, group, ...rest } = c;
      const id = calendarKey(source.sourceId, key);
      const info: CalendarInfo = { ...rest, id, sourceId: source.sourceId, sourceName: group ?? source.sourceName, provider: source.provider, visible: true };
      this.q.run(
        "INSERT INTO calendars (id, source_id, key, info_json, hidden, sort) VALUES (?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET info_json = excluded.info_json, sort = excluded.sort",
        id, source.sourceId, key, JSON.stringify(info), startHidden ? 1 : 0, sort,
      );
    });
  }

  dropCalendarSources(keep: readonly string[]): void {
    for (const r of this.q.all<{ source_id: string }>("SELECT DISTINCT source_id FROM calendars")) if (!keep.includes(r.source_id)) this.q.run("DELETE FROM calendars WHERE source_id = ?", r.source_id);
  }

  setCalendarChoice(id: string, patch: { visible?: boolean; color?: string | null }): void {
    if (patch.visible !== undefined) this.q.run("UPDATE calendars SET hidden = ? WHERE id = ?", patch.visible ? 0 : 1, id);
    if (patch.color !== undefined) this.q.run("UPDATE calendars SET color = ? WHERE id = ?", patch.color, id);
  }

  /** Replaces everything overlapping [from, to) in a calendar. Returns whether anything is different. */
  replaceEvents(calendarId: string, from: number, to: number, events: readonly RemoteEvent[], sync: { version: string | null; at: number; /** Adds the range to what is known instead of replacing it. */ extend?: boolean }): boolean {
    const old = new Map(this.q.all<{ id: string; event_json: string; ref_json: string }>("SELECT id, event_json, ref_json FROM calendar_events WHERE calendar_id = ? AND start_at < ? AND end_at >= ?", calendarId, to, from).map((r) => [r.id, r]));
    let changed = false;
    for (const e of events) {
      const { key, ref, ...event } = e;
      const id = `${calendarId}#${key}`;
      const [eventJson, refJson] = [JSON.stringify(event), JSON.stringify(ref)];
      const was = old.get(id);
      old.delete(id);
      if (was?.event_json === eventJson && was.ref_json === refJson) continue;
      if (was?.event_json !== eventJson) changed = true;
      this.q.run("INSERT OR REPLACE INTO calendar_events (id, calendar_id, uid, start_at, end_at, event_json, ref_json, words) VALUES (?,?,?,?,?,?,?,?)", id, calendarId, e.uid, e.start, e.end, eventJson, refJson, words(e));
    }
    for (const id of old.keys()) this.q.run("DELETE FROM calendar_events WHERE id = ?", id);
    if (sync.extend) this.q.run("UPDATE calendars SET synced_from = MIN(synced_from, ?), synced_to = MAX(synced_to, ?) WHERE id = ?", from, to, calendarId);
    else this.q.run("UPDATE calendars SET version = ?, synced_at = ?, synced_from = ?, synced_to = ? WHERE id = ?", sync.version, sync.at, from, to, calendarId);
    return changed || old.size > 0;
  }

  /** Marks a calendar as read although nothing had to be fetched. */
  touchCalendar(id: string, at: number): void {
    this.q.run("UPDATE calendars SET synced_at = ? WHERE id = ?", at, id);
  }

  /** Makes the next refresh read this calendar again. */
  forgetCalendarVersion(id: string): void {
    this.q.run("UPDATE calendars SET version = NULL WHERE id = ?", id);
  }

  eventsInRange(from: number, to: number): CalendarEvent[] {
    // An event with no length still belongs to the moment it starts.
    return this.q.all<EventRow>(
      `SELECT ${EVENT} FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id
       WHERE c.hidden = 0 AND e.start_at < ? AND (e.end_at > ? OR e.start_at >= ?) ORDER BY e.start_at, e.end_at DESC, e.id`, to, from, from,
    ).map(toEvent);
  }

  eventById(id: string): { event: CalendarEvent; ref: EventRef } | null {
    const r = this.q.get<EventRow>(`SELECT ${EVENT} FROM calendar_events e WHERE e.id = ?`, id);
    return r ? { event: toEvent(r), ref: JSON.parse(r.ref_json) as EventRef } : null;
  }

  /** Gives an event (by id) or all its occurrences (by uid) alerts of their own, or the usual ones whatever its calendar says. Null forgets the choice. */
  setAlerts(key: string, minutes: readonly number[] | "usual" | null): void {
    if (minutes) this.q.run("INSERT OR REPLACE INTO calendar_alerts (key, minutes_json) VALUES (?, ?)", key, JSON.stringify(minutes === "usual" ? null : minutes));
    else this.q.run("DELETE FROM calendar_alerts WHERE key = ?", key);
  }

  /** The same for a whole series: occurrences lose what they were given one by one. */
  setSeriesAlerts(uid: string, minutes: readonly number[] | "usual" | null): void {
    this.q.run("DELETE FROM calendar_alerts WHERE key IN (SELECT id FROM calendar_events WHERE uid = ?)", uid);
    this.setAlerts(uid, minutes);
  }

  /** An event just written, in a calendar that may be hidden. */
  eventAt(calendarId: string, start: number, title: string): CalendarEvent | null {
    const rows = this.q.all<EventRow>(`SELECT ${EVENT} FROM calendar_events e WHERE e.calendar_id = ? AND e.start_at = ? ORDER BY e.rowid DESC`, calendarId, start);
    return rows.map(toEvent).find((e) => e.title === title) ?? null;
  }

  hasAlerts(key: string): boolean {
    return this.q.get("SELECT 1 FROM calendar_alerts WHERE key = ?", key) !== undefined;
  }

  /** Events holding every word, the soonest first and past ones after them; a repeating event counts once each way. */
  searchCalendar(query: string, now: number, limit: number): CalendarEvent[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (terms.length === 0) return [];
    const like = terms.map(() => "e.words LIKE ? ESCAPE '\\'").join(" AND ");
    const args = terms.map((t) => `%${t.replace(/[\\%_]/g, "\\$&")}%`);
    const find = (when: string, order: string) => this.q.all<EventRow & { uid: string }>(
      `SELECT ${EVENT} FROM calendar_events e JOIN calendars c ON c.id = e.calendar_id WHERE c.hidden = 0 AND ${like} AND ${when} ORDER BY ${order} LIMIT 400`, ...args, now);
    const once = (rows: (EventRow & { uid: string })[]) => [...new Map([...rows].reverse().map((r) => [`${r.calendar_id}|${r.uid}`, r])).values()].reverse();
    return [...once(find("e.end_at >= ?", "e.start_at")), ...once(find("e.end_at < ?", "e.start_at DESC"))].slice(0, limit).map(toEvent);
  }

  saveReminders(calendarId: string, list: readonly RemoteReminder[], at: number): boolean {
    const before = JSON.stringify(this.q.all("SELECT id, reminder_json FROM calendar_reminders WHERE calendar_id = ? ORDER BY id", calendarId));
    this.q.run("DELETE FROM calendar_reminders WHERE calendar_id = ?", calendarId);
    for (const { key, ...r } of list) {
      this.q.run("INSERT OR REPLACE INTO calendar_reminders (id, calendar_id, key, due_at, done, reminder_json) VALUES (?,?,?,?,?,?)", `${calendarId}#${key}`, calendarId, key, r.due, r.done ? 1 : 0, JSON.stringify(r));
    }
    this.touchCalendar(calendarId, at);
    return before !== JSON.stringify(this.q.all("SELECT id, reminder_json FROM calendar_reminders WHERE calendar_id = ? ORDER BY id", calendarId));
  }

  /** Reminders due in the range, plus unfinished ones that are overdue or have no date. */
  remindersFor(from: number, to: number, now: number): CalendarReminder[] {
    return this.q.all<{ id: string; calendar_id: string; reminder_json: string }>(
      `SELECT r.* FROM calendar_reminders r JOIN calendars c ON c.id = r.calendar_id
       WHERE c.hidden = 0 AND ((r.due_at >= ? AND r.due_at < ?) OR (r.done = 0 AND (r.due_at IS NULL OR r.due_at < ?))) ORDER BY r.due_at IS NULL, r.due_at, r.id`, from, to, now,
    ).map((r) => ({ ...(JSON.parse(r.reminder_json) as CalendarReminder), id: r.id, calendarId: r.calendar_id }));
  }

  reminderKey(id: string): { calendarId: string; key: string } | null {
    const r = this.q.get<{ calendar_id: string; key: string }>("SELECT calendar_id, key FROM calendar_reminders WHERE id = ?", id);
    return r ? { calendarId: r.calendar_id, key: r.key } : null;
  }
}
