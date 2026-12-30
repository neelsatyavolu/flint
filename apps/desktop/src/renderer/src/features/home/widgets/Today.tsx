import type { JSX } from "react";
import { format } from "date-fns";
import clsx from "clsx";
import type { CalendarEvent, ScheduledSend, ThreadListItem } from "@flint/core";
import { navStore } from "../../../state/nav";
import { showInCalendar } from "../../calendar/calendarStore";
import { dayOf } from "../../calendar/dates";
import { HomeBlock } from "../HomeBlock";
import { todayRows, type TodayRow } from "./todayRows";
import styles from "../HomeView.module.css";

const KIND = { back: "Back", sends: "Sends", event: "Event" } as const;
function open(r: TodayRow): void {
  if (r.kind === "event") showInCalendar(dayOf(Date.now()), r.eventId);
  else if (r.kind === "back") navStore.getState().openThread(r.threadId, { fromOutside: true });
  else navStore.getState().go({ view: "scheduled" });
}

/** Events, snoozed mail coming back and sends going out later today. Hidden when nothing is due. */
export function Today({ events, snoozed, scheduled, now }: { events: readonly CalendarEvent[]; snoozed: readonly ThreadListItem[]; scheduled: readonly ScheduledSend[]; now: number }): JSX.Element | null {
  const rows = todayRows(snoozed, scheduled, now, events);
  if (!rows.length) return null;
  return (
    <HomeBlock title="Today">
      {rows.map((r) => (
        <li key={r.key}>
          <button
            type="button"
            className={styles.row}
            onClick={() => open(r)}
          >
            <span className={clsx("t-data", styles.when)}>{r.kind === "event" && r.allDay ? "All day" : format(r.at, "h:mm a")}</span>
            <span className={clsx("t-data", styles.kind)}>{KIND[r.kind]}</span>
            <span className={styles.subject}>
              {r.subject || "(no subject)"}
              {r.kind === "event" && r.place ? <span className={styles.to}> · {r.place}</span> : null}
              {r.kind === "sends" && r.to ? <span className={styles.to}> to {r.to}</span> : null}
            </span>
          </button>
        </li>
      ))}
    </HomeBlock>
  );
}
