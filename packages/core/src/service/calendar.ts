// The calendar: keeps a copy of every calendar on this computer, reads it again in the background, and sends changes to the
// provider before showing them.
import type { FlintApi } from "../api";
import { macAccess } from "../calendar/macEvents";
import type { CalendarSource, EventRef } from "../calendar/source";
import type { CalendarEvent, CalendarEventInput, CalendarEventPatch, CalendarProblem, EventScope, PendingInvitation } from "../calendar/types";
import { logger } from "../log";
import type { StoredCalendar } from "../store/calendar";
import { FlintError, type RsvpResponse } from "../types";
import { calendarSources, macHelperOf } from "./calendarSources";
import type { ServiceContext } from "./context";
import type { InvitesApi } from "./invites";

const log = logger("service.calendar");
const DAY = 86_400_000;
/** Further back than any view opens at first, so opening one never needs the network. */
const BACK = 120 * DAY;
const AHEAD = 365 * DAY;
const EVERY_MS = 5 * 60_000;
const FIRST_MS = 4_000;
/** Servers with a change marker are read whole this often anyway, in case the marker is wrong. */
const FULL_MS = 6 * 3_600_000;
const MAX_RANGE = 800 * DAY;
const LIMITED = "Penfold can only see your main calendar. Sign in to Google again to see the others.";

export type CalendarApi = Pick<FlintApi,
  | "listCalendars" | "updateCalendar" | "listEvents" | "searchEvents" | "createEvent" | "updateEvent" | "deleteEvent" | "setEventAlerts" | "respondToEvent" | "refreshCalendars"
  | "pendingInvitations" | "saveReminder" | "deleteReminder" | "macCalendarAccess" | "requestMacCalendarAccess">;

export function wireCalendar(ctx: ServiceContext, invites: InvitesApi): { api: CalendarApi; start(): void; stop(): Promise<void> } {
  const problems = new Map<string, CalendarProblem>();
  const limited = new Set<string>();
  const running = new Map<string, Promise<boolean>>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let first: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const sources = (): CalendarSource[] => calendarSources(ctx, (id, on) => void (on ? limited.add(id) : null));
  const changed = (): void => { if (!stopped) ctx.emit({ type: "calendar" }); };
  const base = (): { from: number; to: number } => {
    const today = Math.floor(ctx.now() / DAY) * DAY;
    return { from: today - BACK, to: today + AHEAD };
  };

  /** Runs one after the other per source, so two readings never overwrite each other. */
  function queued(id: string, job: () => Promise<boolean>): Promise<boolean> {
    const next = (running.get(id) ?? Promise.resolve(false)).catch(() => false).then(() => (stopped ? false : job()));
    running.set(id, next);
    void next.catch(() => undefined).finally(() => { if (running.get(id) === next) running.delete(id); });
    return next;
  }

  const eventsOf = async (source: CalendarSource, cal: StoredCalendar, from: number, to: number) =>
    (await source.events(cal.key, from, to)).map((e) => ({ ...e, editable: e.editable && cal.writable }));

  async function readEvents(source: CalendarSource, cal: StoredCalendar, version: string | null): Promise<boolean> {
    if (cal.kind === "reminders") return source.reminders ? ctx.store.saveReminders(cal.id, await source.reminders(cal.key), ctx.now()) : false;
    const { from, to } = base();
    const events = await eventsOf(source, cal, from, to);
    if (stopped || !ctx.store.calendarRow(cal.id)) return false;
    return ctx.store.transaction(() => ctx.store.replaceEvents(cal.id, from, to, events, { version, at: ctx.now() }));
  }

  async function readSource(source: CalendarSource): Promise<boolean> {
    const before = JSON.stringify(problems.get(source.id));
    let different = false;
    try {
      limited.delete(source.id);
      const list = await source.calendars();
      const was = JSON.stringify(ctx.store.calendarRows().filter((c) => c.sourceId === source.id).map(publicOf));
      ctx.store.transaction(() => ctx.store.saveCalendars({ sourceId: source.id, sourceName: source.name, provider: source.provider }, list));
      const rows = ctx.store.calendarRows().filter((c) => c.sourceId === source.id);
      different = was !== JSON.stringify(rows.map(publicOf));
      const failed: unknown[] = [];
      for (const cal of rows) {
        const version = list.find((c) => c.key === cal.key)?.version ?? null;
        const same = version !== null && version === cal.version && cal.syncedAt !== null && ctx.now() - (cal.syncedAt ?? 0) < FULL_MS;
        // Hidden calendars are read when they are turned on.
        if (!cal.visible || same) continue;
        try { different = (await readEvents(source, cal, version)) || different; } catch (error) { failed.push(error); }
      }
      if (failed.length) throw failed[0];
      if (limited.has(source.id)) problems.set(source.id, { sourceId: source.id, name: source.name, message: LIMITED, signIn: true });
      else problems.delete(source.id);
    } catch (error) {
      const e = error instanceof FlintError ? error : new FlintError("internal", "This calendar could not be updated.");
      log.info("calendar read failed", { source: source.provider, code: e.code });
      problems.set(source.id, { sourceId: source.id, name: source.name, message: e.message, signIn: e.code === "auth" });
    }
    return different || before !== JSON.stringify(problems.get(source.id));
  }

  let refreshing: Promise<void> | null = null;
  function refresh(): Promise<void> {
    refreshing ??= (async () => {
      const list = sources();
      const known = new Set(ctx.store.calendarRows().map((c) => c.sourceId));
      ctx.store.dropCalendarSources(list.map((s) => s.id));
      for (const id of [...problems.keys()]) if (!list.some((s) => s.id === id)) problems.delete(id);
      if ([...known].some((id) => !list.some((s) => s.id === id))) changed();
      await Promise.all(list.map(async (s) => { if (await queued(s.id, () => readSource(s))) changed(); }));
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  const sourceOf = (cal: StoredCalendar): CalendarSource => {
    const source = sources().find((s) => s.id === cal.sourceId);
    if (!source) throw new FlintError("not_found", "That calendar account is no longer connected.");
    return source;
  };
  const requireCalendar = (id: string): StoredCalendar => {
    const cal = ctx.store.calendarRow(id);
    if (!cal) throw new FlintError("not_found", "That calendar no longer exists.");
    return cal;
  };
  const requireEvent = (id: string): { event: CalendarEvent; ref: EventRef; cal: StoredCalendar; source: CalendarSource } => {
    const hit = ctx.store.eventById(id);
    if (!hit) throw new FlintError("not_found", "That event is no longer on your calendar.");
    const cal = requireCalendar(hit.event.calendarId);
    return { ...hit, cal, source: sourceOf(cal) };
  };

  /** Changes the provider, then reads the calendar back: what is shown is what was really saved. */
  async function write(source: CalendarSource, cal: StoredCalendar, job: () => Promise<void>): Promise<void> {
    await queued(source.id, async () => {
      try {
        await job();
      } finally {
        ctx.store.forgetCalendarVersion(cal.id);
        await readEvents(source, cal, null).catch((error: Error) => log.info("reading back failed", { reason: error.message }));
        changed();
      }
      return true;
    });
  }

  /** Reads the part of a range this computer has never seen. The known part stays one piece. True when that brought anything. */
  async function fill(from: number, to: number): Promise<boolean> {
    let found = false;
    const list = sources();
    await Promise.all(ctx.store.calendarRows().filter((c) => c.visible && c.kind === "events" && c.syncedFrom !== null && (from < c.syncedFrom || to > (c.syncedTo ?? 0))).map(async (cal) => {
      const source = list.find((s) => s.id === cal.sourceId);
      if (!source) return;
      await queued(source.id, async () => {
        const now = ctx.store.calendarRow(cal.id);
        if (!now?.syncedFrom || !now.syncedTo) return false;
        const parts = [...(from < now.syncedFrom ? [[from, now.syncedFrom] as const] : []), ...(to > now.syncedTo ? [[now.syncedTo, to] as const] : [])];
        for (const [a, b] of parts) {
          const events = await eventsOf(source, cal, a, b);
          found = ctx.store.transaction(() => ctx.store.replaceEvents(cal.id, a, b, events, { version: null, at: ctx.now(), extend: true })) || found;
        }
        return true;
      }).catch((error: Error) => log.info("reading a range failed", { reason: error.message }));
    }));
    return found;
  }

  /** Events that would be noticed twice: the same meeting on a calendar here and on the copy macOS keeps of it. */
  function once(events: CalendarEvent[]): CalendarEvent[] {
    const mac = new Set(ctx.store.calendarRows().filter((c) => c.provider === "mac").map((c) => c.id));
    const direct = new Set(events.filter((e) => !mac.has(e.calendarId)).map((e) => `${e.uid}|${e.start}`));
    return events.filter((e) => !mac.has(e.calendarId) || !direct.has(`${e.uid}|${e.start}`));
  }

  async function pending(): Promise<PendingInvitation[]> {
    const now = ctx.now();
    const events = once(ctx.store.eventsInRange(now, now + AHEAD));
    const out = new Map<string, PendingInvitation>();
    const answered = new Set(events.filter((e) => e.yourResponse && e.yourResponse !== "needs-action").map((e) => e.uid));
    for (const e of events) {
      if (e.yourResponse !== "needs-action" || out.has(e.uid)) continue;
      out.set(e.uid, {
        uid: e.uid, title: e.title, start: e.start, end: e.end, allDay: e.allDay, startDate: e.startDate, location: e.location ?? e.conference?.label ?? null, organizer: e.organizer,
        guestCount: e.guests.length, repeats: e.repeats, clashes: [], eventId: e.id, messageId: null, threadId: null, accountId: null,
      });
    }
    for (const { invite, messageId, accountId } of ctx.store.upcomingInvites({ from: now, to: null, limit: 200 })) {
      const mine = invite.attendees.find((a) => a.isYou);
      if (invite.method !== "REQUEST" || !mine || (invite.end <= now && !invite.recurrence) || answered.has(invite.uid)) continue;
      const known = out.get(invite.uid);
      const threadId = ctx.store.getMessage(messageId)?.threadId ?? null;
      if (known) { out.set(invite.uid, { ...known, messageId, threadId, accountId }); continue; }
      const said = ctx.store.getResponse(accountId, invite.uid, invite.recurrenceId ?? "");
      if ((said && said.sequence >= invite.sequence) || mine.response !== "needs-action") continue;
      out.set(invite.uid, {
        uid: invite.uid, title: invite.title, start: invite.start, end: invite.end, allDay: invite.allDay, startDate: invite.startDate, location: invite.location ?? invite.conference?.label ?? null,
        organizer: invite.organizer, guestCount: invite.attendees.length, repeats: invite.recurrence !== null, clashes: [], eventId: null, messageId, threadId, accountId,
      });
    }
    const blocking = events.filter((e) => e.busy && !e.allDay && e.status !== "cancelled" && e.yourResponse !== "declined" && e.yourResponse !== "needs-action");
    return [...out.values()].sort((a, b) => a.start - b.start)
      .map((p) => ({ ...p, clashes: p.allDay ? [] : [...new Set(blocking.filter((e) => e.uid !== p.uid && e.start < p.end && e.end > p.start).map((e) => e.title))] }));
  }

  const checkTimes = (p: CalendarEventPatch): void => {
    if (p.allDay ? !(p.startDate && p.endDate && p.endDate > p.startDate) : p.start !== undefined && p.end !== undefined && p.end < p.start) throw new FlintError("invalid", "The event ends before it starts.");
  };
  const checkGuests = (cal: StoredCalendar, p: CalendarEventPatch): void => {
    if (p.guests?.length && !cal.canInvite) throw new FlintError("invalid", cal.provider === "mac" ? "macOS doesn't let apps invite people. Pick a calendar from an account connected to Penfold." : "This calendar can't send invitations.");
  };

  /** CalDAV servers write to guests themselves and can't be asked not to. */
  const checkQuiet = (cal: StoredCalendar, guests: { address: string; isYou?: boolean }[], notify: boolean | undefined): void => {
    if (notify === false && cal.provider === "caldav" && guests.some((g) => !g.isYou)) throw new FlintError("invalid", "This calendar's server always emails guests, so this can't be done without telling them.");
  };

  /** After alerts were saved at the provider, that is what counts, except that macOS can't store "none". */
  const keepAlerts = (cal: StoredCalendar, uid: string, alerts: number[] | null, one?: string): void => {
    const lost = cal.provider === "mac" && alerts?.length === 0;
    if (one) ctx.store.setAlerts(one, lost || ctx.store.hasAlerts(uid) ? alerts ?? "usual" : null);
    else ctx.store.setSeriesAlerts(uid, lost ? [] : null);
    changed();
  };

  const api: CalendarApi = {
    listCalendars: async () => ctx.store.calendarRows().map(publicOf),
    async updateCalendar(id, patch) {
      requireCalendar(id);
      if (patch.color && !/^#[0-9a-f]{6}$/i.test(patch.color)) throw new FlintError("invalid", "That color isn't valid.");
      ctx.store.setCalendarChoice(id, patch);
      changed();
      const cal = requireCalendar(id);
      if (patch.visible && (cal.syncedAt === null || ctx.now() - cal.syncedAt > EVERY_MS)) {
        const source = sourceOf(cal);
        void queued(source.id, () => readEvents(source, cal, null)).then(changed, (error: Error) => log.info("reading a calendar failed", { reason: error.message }));
      }
      return publicOf(cal);
    },
    async listEvents({ from, to }) {
      if (!(to > from) || to - from > MAX_RANGE) throw new FlintError("invalid", "That range doesn't work.");
      // What is known shows at once; the rest follows as a change.
      void fill(from, to).then((found) => { if (found) changed(); });
      const shown = ctx.store.calendarRows().filter((c) => c.visible);
      const at = shown.map((c) => c.syncedAt);
      return {
        events: once(ctx.store.eventsInRange(from, to)), reminders: ctx.store.remindersFor(from, to, ctx.now()), problems: [...problems.values()],
        syncedAt: at.some((t) => t === null) || at.length === 0 ? null : Math.min(...(at as number[])),
      };
    },
    searchEvents: async (query, limit = 50) => once(ctx.store.searchCalendar(query, ctx.now(), Math.min(200, limit))),
    async createEvent(input: CalendarEventInput, opts) {
      const cal = requireCalendar(input.calendarId);
      if (!cal.writable || cal.kind !== "events") throw new FlintError("permission", "Events can't be added to that calendar.");
      checkTimes(input);
      checkGuests(cal, input);
      checkQuiet(cal, input.guests, opts?.notify);
      const source = sourceOf(cal);
      await write(source, cal, () => source.create(cal.key, input, opts?.notify !== false));
      const made = input.alerts ? ctx.store.eventAt(cal.id, input.start, input.title) : null;
      if (made) keepAlerts(cal, made.uid, input.alerts);
    },
    async updateEvent(id, patch, opts) {
      const { event, ref, cal, source } = requireEvent(id);
      if (!event.editable) throw new FlintError("permission", "Only the organizer can change this event.");
      checkTimes({ ...patch, ...(patch.allDay === undefined && event.allDay && (patch.startDate || patch.endDate) ? { allDay: true, startDate: patch.startDate ?? event.startDate, endDate: patch.endDate ?? event.endDate } : {}) });
      checkGuests(cal, patch);
      checkQuiet(cal, [...event.guests, ...(patch.guests ?? [])], opts?.notify);
      await write(source, cal, () => source.update(cal.key, event, ref, patch, { scope: opts?.scope ?? "this", notify: opts?.notify !== false }));
      if (patch.alerts === undefined) return;
      const scope = opts?.scope ?? "this";
      // "This and following" makes a new series of its own.
      const from = scope === "following" ? ctx.store.eventAt(cal.id, patch.start ?? event.start, patch.title ?? event.title) : null;
      keepAlerts(cal, from?.uid ?? event.uid, patch.alerts, event.repeats && scope === "this" ? event.id : undefined);
    },
    async setEventAlerts(id, minutes) {
      const { event } = requireEvent(id);
      if (minutes && (minutes.length > 5 || minutes.some((m) => !Number.isInteger(m) || m < 0 || m > 40_320))) throw new FlintError("invalid", "An event can have up to five alerts, at most four weeks before.");
      ctx.store.setSeriesAlerts(event.uid, minutes ?? "usual");
      changed();
    },
    async deleteEvent(id, opts) {
      const { event, ref, cal, source } = requireEvent(id);
      if (!cal.writable) throw new FlintError("permission", "Events on that calendar can't be deleted.");
      if (event.editable) checkQuiet(cal, event.guests, opts?.notify);
      await write(source, cal, () => source.remove(cal.key, event, ref, { scope: opts?.scope ?? "this", notify: opts?.notify !== false }));
    },
    async respondToEvent(id, response: RsvpResponse, scope: EventScope = "all") {
      const { event, ref, cal, source } = requireEvent(id);
      if (source.respond) return write(source, cal, () => source.respond!(cal.key, event, ref, response, scope));
      const mail = ctx.store.upcomingInvites({ from: 0, to: null, limit: 1000 }).find((i) => i.invite.uid === event.uid);
      if (!mail) throw new FlintError("invalid", "macOS doesn't let apps answer invitations. Answer this one in Apple Calendar.");
      await invites.rsvp(mail.messageId, response);
      changed();
    },
    refreshCalendars: refresh,
    pendingInvitations: pending,
    async saveReminder({ id, calendarId, ...rest }) {
      const at = id ? ctx.store.reminderKey(id) : calendarId ? { calendarId, key: null } : null;
      if (!at) throw new FlintError("not_found", "That reminder no longer exists.");
      const cal = requireCalendar(at.calendarId);
      const source = sourceOf(cal);
      if (!source.saveReminder) throw new FlintError("invalid", "Reminders can't be added there.");
      await write(source, cal, () => source.saveReminder!(cal.key, { key: at.key, ...rest }));
    },
    async deleteReminder(id) {
      const at = ctx.store.reminderKey(id);
      if (!at) return;
      const cal = requireCalendar(at.calendarId);
      const source = sourceOf(cal);
      await write(source, cal, () => source.removeReminder!(cal.key, at.key));
    },
    async macCalendarAccess() {
      const mac = macHelperOf(ctx);
      return mac ? macAccess(mac) : { events: "unsupported", reminders: "unsupported" };
    },
    async requestMacCalendarAccess() {
      const mac = macHelperOf(ctx);
      if (!mac) return { events: "unsupported", reminders: "unsupported" };
      await mac({ op: "request" });
      const access = await macAccess(mac);
      if (access.events === "granted" || access.reminders === "granted") {
        ctx.updateSettings({ calendar: { macCalendars: true } });
        void refresh();
      }
      return access;
    },
  };

  /** Accounts added, removed or signed in again, and the Mac's calendars turned on or off. */
  const fingerprint = (): string => JSON.stringify([
    ctx.store.listAccounts().map((a) => [a.id, a.calendarScope]), ctx.store.listCalendarAccountRows().map((r) => [r.id, r.status === "needs-signin"]), ctx.getSettings().calendar.macCalendars,
  ]);
  let print = "";
  return {
    api,
    start() {
      print = fingerprint();
      first = setTimeout(() => void refresh(), FIRST_MS);
      timer = setInterval(() => void refresh(), EVERY_MS);
      first.unref?.();
      timer.unref?.();
      ctx.bus.subscribe((e) => {
        if (stopped || (e.type !== "mail_changed" && e.type !== "settings")) return;
        const next = fingerprint();
        if (next === print) return;
        print = next;
        void refresh();
      });
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      if (first) clearTimeout(first);
      await Promise.allSettled([...running.values()]);
    },
  };
}

function publicOf({ key: _k, version: _v, syncedFrom: _f, syncedTo: _t, syncedAt: _a, ...info }: StoredCalendar) {
  return info;
}
