import type { ThreadDetail } from "@flint/core";
import { calendarStore, defaultCalendar, newDraft, reloadCalendar, showInCalendar, startDraft, type NewEvent } from "./calendarStore";
import { dayOf } from "./dates";
import { readQuick } from "./quick";

const CLOCK = /\b\d{1,2}(:\d\d)?\s?[ap]\.?m\b|\b\d{1,2}:\d\d\b/i;
const DAY = /\b(today|tonight|tomorrow|mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d|\b\d{1,2}\/\d{1,2}\b/i;
const LONGEST_LINE = 200;

/** The one time the newest message names. Null when it names none or several: a wrong guess is worse than an empty field. */
function timeIn(text: string, sent: number, minutes: number): Pick<NewEvent, "start" | "end"> | null {
  const lines = text.split(/\n|(?<=[.!?])\s+(?=[A-Z])/).filter((l) => !l.startsWith(">") && l.length <= LONGEST_LINE && CLOCK.test(l) && DAY.test(l));
  const found = lines.map((l) => (/\bor\b/i.test(l) ? null : readQuick(l.replace(/[.!?,;]+(?=\s|$)/g, ""), minutes, sent)?.patch));
  const starts = new Set(found.map((p) => (p && !p.allDay ? p.start : null)));
  const first = found[0];
  return starts.size === 1 && first && !first.allDay && first.start! >= sent ? { start: first.start!, end: first.end! } : null;
}

/** An event about a conversation: its subject, the time it names, and the people the user writes with in it. */
export function eventFrom(thread: Pick<ThreadDetail, "subject" | "messages">, minutes: number): NewEvent {
  const newest = thread.messages.findLast((m) => !m.isFromMe) ?? thread.messages.at(-1);
  // Someone the user never answered may be a newsletter, so only a real exchange fills in guests.
  const sent = thread.messages.filter((m) => m.isFromMe);
  const mine = new Set(sent.flatMap((m) => m.from.map((a) => a.address.toLowerCase())));
  const people = sent.length ? thread.messages.flatMap((m) => [...m.from, ...m.to, ...m.cc]) : [];
  const guests = [...new Map(people.map((a) => [a.address.toLowerCase(), a])).entries()].filter(([address]) => !mine.has(address));
  return {
    title: thread.subject.replace(/^\s*((re|fwd?|aw|wg)\s*:\s*)+/i, "").trim(),
    guests: guests.map(([address, a]) => ({ address, name: a.name, optional: false })),
    ...(newest?.text ? timeIn(newest.text, newest.date, minutes) : null),
  };
}

/** Opens the Calendar on a new event about this conversation. Nothing is saved or sent until the user says so. */
export async function addToCalendar(thread: Pick<ThreadDetail, "subject" | "messages">, settings: { defaultCalendarId: string | null; defaultMinutes: number }): Promise<void> {
  const from = eventFrom(thread, settings.defaultMinutes);
  if (!calendarStore.getState().ready) await reloadCalendar();
  showInCalendar(dayOf(from.start ?? Date.now()));
  if (defaultCalendar(settings.defaultCalendarId)) startDraft(newDraft(from, settings));
}
