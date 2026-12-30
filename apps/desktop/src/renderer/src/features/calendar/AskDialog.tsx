import { useState } from "react";
import type { EventScope } from "@flint/core";
import { Button, Dialog } from "../../ui";
import { askChange, useCalendar } from "./calendarStore";
import type { CalendarActions } from "./useCalendarActions";
import styles from "./AskDialog.module.css";

const SCOPES: { value: EventScope; label: string }[] = [{ value: "this", label: "This event" }, { value: "following", label: "This and the ones after it" }, { value: "all", label: "All of them" }];

/** Which ones to change, and whether to tell the guests. */
export function AskDialog({ actions }: { actions: CalendarActions }) {
  const ask = useCalendar((c) => c.ask);
  const calendars = useCalendar((c) => c.calendars);
  const [scope, setScope] = useState<EventScope>("this");
  if (!ask) return null;
  const { event, patch } = ask;
  const close = () => { askChange(null); setScope("this"); };
  // A new rule can't be for one day only.
  const scopes = patch && "rrule" in patch ? SCOPES.slice(1) : SCOPES;
  const picked = event.repeats ? (scopes.some((s) => s.value === scope) ? scope : "all") : "this";
  const others = [...event.guests, ...(patch?.guests ?? [])].some((g) => !("isYou" in g && g.isYou));
  const mine = event.editable;
  const tell = others && mine;
  // CalDAV servers email guests themselves; there is no quiet way.
  const quiet = calendars.find((c) => c.id === event.calendarId)?.provider !== "caldav";
  const go = (notify: boolean) => {
    if (patch) void actions.change(event, patch, { scope: picked, notify });
    else void actions.remove(event, { scope: picked, notify });
    close();
  };
  const removing = !patch;
  return (
    <Dialog
      open onClose={close} width={400} title={removing ? (mine ? "Delete event?" : "Remove from your calendar?") : event.repeats ? "Change which ones?" : "Tell the guests?"}
      footer={tell ? <>{quiet ? <Button variant="ghost" onClick={() => go(false)}>{removing ? "Delete without telling" : "Save without telling"}</Button> : <Button variant="ghost" onClick={close}>Cancel</Button>}<Button variant={removing ? "danger" : "primary"} onClick={() => go(true)}>{removing ? "Delete and tell guests" : "Save and tell guests"}</Button></>
        : <><Button variant="ghost" onClick={close}>Cancel</Button><Button variant={removing ? "danger" : "primary"} onClick={() => go(false)}>{removing ? (mine ? "Delete" : "Remove") : "Save"}</Button></>}
    >
      <p className={styles.what}>{event.title}</p>
      {tell ? <p className={styles.note}>{event.repeats ? quiet ? "Guests can get an email about this." : "Guests get an email about this." : `${event.guests.length || patch?.guests?.length} ${(event.guests.length || patch?.guests?.length) === 1 ? "person is" : "people are"} on this event. They ${quiet ? "can " : ""}get an email about it.`}</p> : null}
      {event.repeats ? <div role="radiogroup" aria-label="Which ones" className={styles.scopes}>{scopes.map((s) => <label key={s.value}><input type="radio" name="scope" checked={picked === s.value} onChange={() => setScope(s.value)} />{s.label}</label>)}</div> : null}
    </Dialog>
  );
}
