import { useMemo } from "react";
import type { CalendarEvent, CalendarEventPatch, CalendarReminder, EventScope, PendingInvitation, RsvpResponse } from "@flint/core";
import { useToast } from "../../ui/Toast";
import { addReminder, answerEvent, answerPending, askChange, calendarStore, changeEvent, checkReminder, closeRail, createEvent, needsAsking, removeEvent, setAlerts, startDraft, type EventDraft } from "./calendarStore";

const why = (error: unknown): string => (error instanceof Error && error.message ? error.message : "Try again.");

/** The calendar's changes with their messages: what failed, and Undo where it is safe. */
export function useCalendarActions() {
  const toast = useToast();
  return useMemo(() => {
    const run = (job: Promise<unknown>, failed: string, done?: string): Promise<boolean> => job.then(
      () => { if (done) toast.show({ message: done }); return true; },
      (error: unknown) => { toast.show({ message: `${failed} ${why(error)}`, level: "error", timeout: 8000 }); return false; },
    );
    const change = (event: CalendarEvent, patch: CalendarEventPatch, opts: { scope: EventScope; notify: boolean }) => {
      const back: CalendarEventPatch = { title: event.title, start: event.start, end: event.end, allDay: event.allDay, startDate: event.startDate, endDate: event.endDate };
      const moved = "start" in patch && !patch.guests && !event.repeats && !opts.notify;
      return run(changeEvent(event, patch, opts), "Couldn't change the event.").then((ok) => {
        if (ok && moved) toast.show({ message: "Event moved", action: { label: "Undo", onClick: () => void run(changeEvent({ ...event, ...patch } as CalendarEvent, back, opts), "Couldn't move it back.") } });
        return ok;
      });
    };
    return {
      create: (draft: EventDraft, notify: boolean) => run(createEvent(draft, notify), "Couldn't create the event.", notify ? "Invitations sent" : "Event created"),
      change,
      /** Asks first when the event repeats or has guests. */
      tryChange: (event: CalendarEvent, patch: CalendarEventPatch) => (needsAsking(event) || patch.guests?.length ? askChange({ event, patch }) : void change(event, patch, { scope: "this", notify: false })),
      remove: (event: CalendarEvent, opts: { scope: EventScope; notify: boolean }) => run(removeEvent(event, opts), "Couldn't delete the event.", "Event deleted"),
      tryRemove: (event: CalendarEvent) => askChange({ event, patch: null }),
      answer: (event: CalendarEvent, response: RsvpResponse) => run(answerEvent(event, response), "Couldn't send your answer."),
      alerts: (event: CalendarEvent, minutes: number[] | null) => run(setAlerts(event, minutes), "Couldn't change the alerts."),
      answerPending: (p: PendingInvitation, response: RsvpResponse) => run(answerPending(p, response), "Couldn't send your answer.", response === "accepted" ? `Accepted ${p.title}` : response === "tentative" ? `Answered maybe to ${p.title}` : `Declined ${p.title}`),
      /** Closes the card at once; `draft` brings it back when the reminder could not be saved. */
      remind: async (input: Parameters<typeof addReminder>[0], draft: EventDraft) => {
        closeRail();
        if (!(await run(addReminder(input), "Couldn't add the reminder.", "Reminder added")) && !calendarStore.getState().draft) startDraft(draft);
      },
      check: (r: CalendarReminder, done: boolean) => run(checkReminder(r, done), "Couldn't update the reminder."),
    };
  }, [toast]);
}
export type CalendarActions = ReturnType<typeof useCalendarActions>;
export const eventById = (id: string | null): CalendarEvent | undefined => calendarStore.getState().events.find((e) => e.id === id);
