import type { InviteResponse, RsvpResponse } from "../types";
import type { CalendarEvent, CalendarEventInput, CalendarEventPatch, CalendarInfo, CalendarReminder, EventScope } from "./types";

/** What a provider needs to find an event again. Kept beside the event in the database and never leaves the engine. */
export type EventRef =
  | { kind: "google"; id: string; seriesId: string | null; /** The occurrence's original start, ms. */ originalStart: number }
  | { kind: "caldav"; url: string; etag: string | null; /** RECURRENCE-ID text of this occurrence, null for a single event. */ recurrenceId: string | null; originalStart: number }
  | { kind: "mac"; id: string; occurrence: number };

export type RemoteCalendar = Pick<CalendarInfo, "kind" | "name" | "color" | "writable" | "canInvite" | "canMeet" | "isPrimary"> & {
  /** Unique within the source: Google's calendar id, the CalDAV URL, the EventKit identifier. */
  key: string;
  /** Changes whenever anything in the calendar does, when the server offers one. Null: always read it again. */
  version: string | null;
  /** Shown under this name instead of the source's (macOS calendars belong to different accounts). */
  group?: string;
  /** Off until the user turns it on. */
  startHidden?: boolean;
};

/** An event as a provider returned it. `key` is unique within its calendar and stable between reads. */
export type RemoteEvent = Omit<CalendarEvent, "id" | "calendarId"> & { key: string; ref: EventRef };
export type RemoteReminder = Omit<CalendarReminder, "id" | "calendarId"> & { key: string };

export type WriteOptions = { scope: EventScope; /** Tell the guests by email. */ notify: boolean };

/** One account's calendars. Every method throws FlintError ("auth", "network", "not_found", "permission", "conflict", "invalid"). */
export interface CalendarSource {
  readonly id: string;
  readonly name: string;
  readonly provider: CalendarInfo["provider"];
  calendars(): Promise<RemoteCalendar[]>;
  events(calendar: string, from: number, to: number): Promise<RemoteEvent[]>;
  create(calendar: string, input: CalendarEventInput, notify: boolean): Promise<void>;
  update(calendar: string, event: CalendarEvent, ref: EventRef, patch: CalendarEventPatch, opts: WriteOptions): Promise<void>;
  remove(calendar: string, event: CalendarEvent, ref: EventRef, opts: WriteOptions): Promise<void>;
  /** Absent when the provider can't answer (macOS). */
  respond?(calendar: string, event: CalendarEvent, ref: EventRef, response: RsvpResponse, scope: EventScope): Promise<void>;
  reminders?(calendar: string): Promise<RemoteReminder[]>;
  saveReminder?(calendar: string, reminder: { key: string | null; title?: string; due?: number | null; dueHasTime?: boolean; done?: boolean }): Promise<void>;
  removeReminder?(calendar: string, key: string): Promise<void>;
}

export const responseOf = (word: string | undefined): InviteResponse =>
  word === "accepted" || word === "tentative" || word === "declined" ? word : "needs-action";
