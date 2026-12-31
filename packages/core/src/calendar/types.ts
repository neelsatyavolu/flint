// The calendar itself (the Calendar page and the menu bar). Invitations inside mail have their own types in ../types.ts.
import type { AccountId, Address, InviteConference, InviteResponse, MessageRowId, ThreadId } from "../types";

/** Where events come from: Google's API, a CalDAV server, or the calendars set up in macOS (EventKit). */
export type CalendarProvider = "google" | "caldav" | "mac";

export type CalendarInfo = {
  id: string;
  /** The account it belongs to: a calendar account id, "mail:<account id>" for a Gmail sign-in, or "mac". */
  sourceId: string;
  /** What the account is called in the list: an address, or "iCloud" for a macOS calendar. */
  sourceName: string;
  provider: CalendarProvider;
  /** "reminders" is a list in Apple Reminders. */
  kind: "events" | "reminders";
  name: string;
  /** "#rrggbb": the user's pick, else the provider's. */
  color: string;
  writable: boolean;
  /** People can be invited to events here. macOS does not let other apps invite people, so never for "mac". */
  canInvite: boolean;
  /** Google Meet links can be added to events here. */
  canMeet: boolean;
  visible: boolean;
  /** The provider's own main calendar. */
  isPrimary: boolean;
};

export type CalendarGuest = { name: string; address: string; response: InviteResponse; optional: boolean; isYou: boolean; isOrganizer: boolean };

export type CalendarEvent = {
  id: string;
  calendarId: string;
  /** iCalendar UID, shared by every occurrence and by the invitation mail. */
  uid: string;
  title: string;
  /** Epoch ms. All-day events: 00:00 UTC on startDate / endDate, so read the dates instead. */
  start: number;
  end: number;
  allDay: boolean;
  /** All-day only: first day, and the day after the last one ("2026-12-31"). */
  startDate: string | null;
  endDate: string | null;
  timeZone: string | null;
  location: string | null;
  description: string | null;
  conference: InviteConference | null;
  guests: CalendarGuest[];
  organizer: Address | null;
  /** Null when the user is not a guest (their own event). */
  yourResponse: InviteResponse | null;
  status: "confirmed" | "tentative" | "cancelled";
  /** False for events marked "free". */
  busy: boolean;
  repeats: boolean;
  /** The series' rule without "RRULE:", when the provider tells it with the occurrence. */
  rrule: string | null;
  /** "Weekly on Tuesday", when known. */
  repeatText: string | null;
  /** Minutes before the start; empty is none. Null: the user's usual alerts apply. */
  alerts: number[] | null;
  /** The user may change or delete it. */
  editable: boolean;
  /** Opens it where it lives (Google Calendar). */
  link: string | null;
};

export type CalendarReminder = {
  id: string;
  calendarId: string;
  title: string;
  notes: string | null;
  /** Epoch ms; date-only reminders: local midnight. */
  due: number | null;
  dueHasTime: boolean;
  done: boolean;
  repeats: boolean;
};

/** Which occurrences a change to a repeating event touches. */
export type EventScope = "this" | "following" | "all";

export type CalendarEventInput = {
  calendarId: string;
  title: string;
  /** Timed: start and end. All-day: startDate and endDate (exclusive), and start/end are ignored. */
  start: number;
  end: number;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  /** IANA zone the event lives in. */
  timeZone: string;
  location: string;
  description: string;
  guests: { address: string; name: string; optional: boolean }[];
  rrule: string | null;
  alerts: number[] | null;
  busy: boolean;
  /** Adds a Google Meet link (Google calendars only). */
  meet: boolean;
};
export type CalendarEventPatch = Partial<Omit<CalendarEventInput, "calendarId">>;

/** Something that stopped a calendar from updating. The events already on this computer are still shown. */
export type CalendarProblem = { sourceId: string; name: string; message: string; signIn: boolean };

export type CalendarRange = {
  events: CalendarEvent[];
  reminders: CalendarReminder[];
  problems: CalendarProblem[];
  /** When the oldest of the shown calendars last updated for this range. Null: some have never been read. */
  syncedAt: number | null;
};

/** An invitation nobody has answered: on a calendar, in the mail, or both. */
export type PendingInvitation = {
  uid: string;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  startDate: string | null;
  location: string | null;
  organizer: Address | null;
  guestCount: number;
  repeats: boolean;
  /** Titles of events at the same time. */
  clashes: string[];
  /** Answer it with respondToEvent. */
  eventId: string | null;
  /** The invitation mail, answered with rsvp when there is no eventId. */
  messageId: MessageRowId | null;
  threadId: ThreadId | null;
  accountId: AccountId | null;
};

/** Whether Penfold may read the calendars and reminders set up in macOS. */
export type MacCalendarAccess = {
  events: "granted" | "denied" | "ask" | "unsupported";
  reminders: "granted" | "denied" | "ask" | "unsupported";
};

/** What the menu bar can show, in the order the user put them. */
export const MENU_BAR_ITEMS = ["icon", "date", "event", "countdown", "left", "week", "time", "clock", "day", "year"] as const;
export type MenuBarItem = (typeof MENU_BAR_ITEMS)[number];

/** Parts of the menu bar calendar that can be turned off. */
export const PANEL_PARTS = ["greeting", "month", "dots", "invitations", "filters", "places", "clocks"] as const;
export type PanelPart = (typeof PANEL_PARTS)[number];

export type CalendarSettings = {
  weekStart: "system" | "sunday" | "monday" | "saturday";
  /** Where new events go. Null: the first main calendar. */
  defaultCalendarId: string | null;
  defaultMinutes: number;
  weekNumbers: boolean;
  showDeclined: boolean;
  hideEmptyDays: boolean;
  /** Read the calendars and reminders set up in macOS. */
  macCalendars: boolean;
  /** "window" is the bar at the bottom of the screen. */
  alertStyle: "off" | "notification" | "window";
  /** The usual alerts, in minutes before the start. An event with its own alerts keeps those. */
  alertMinutes: number[];
  /** Only events with a video link or other people. */
  alertMeetingsOnly: boolean;
  alertSound: boolean;
  /** Blurs the bottom of the screen behind the reminder bar. */
  alertBlur: boolean;
  menuBar: boolean;
  menuBarItems: MenuBarItem[];
  /** What the "icon" item is: today's number in a calendar page, or Penfold's mark. */
  menuBarIcon: "day" | "mark";
  panelParts: PanelPart[];
  /** How many days ahead the menu bar calendar lists. */
  panelDays: number;
  /** Global shortcut that joins the current or next meeting. "" is off. */
  joinShortcut: string;
  /** Global shortcut that opens the menu bar panel. "" is off. */
  panelShortcut: string;
  /** IANA zones shown as world clocks. */
  zones: string[];
  /** Days the user marked. */
  markers: { date: string; label: string }[];
};

export const DEFAULT_CALENDAR_SETTINGS: CalendarSettings = {
  weekStart: "system", defaultCalendarId: null, defaultMinutes: 30, weekNumbers: false, showDeclined: false, hideEmptyDays: true, macCalendars: false,
  alertStyle: "window", alertMinutes: [5], alertMeetingsOnly: false, alertSound: true, alertBlur: true, menuBar: false, menuBarItems: ["icon", "event", "countdown"],
  menuBarIcon: "day", panelParts: [...PANEL_PARTS], panelDays: 14,
  joinShortcut: "Command+Shift+J", panelShortcut: "", zones: [], markers: [],
};
