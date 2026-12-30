import { useEffect, useState } from "react";
import { Video, X } from "lucide-react";
import type { CalendarEvent } from "@flint/core";
import { flint } from "../../../lib/api";
import { getHost, openExternal } from "../../../lib/host";
import { Button, IconButton } from "../../../ui";
import { useNow } from "../../home/useNow";
import { spanText, untilText } from "../dates";
import styles from "./AlertWindow.module.css";

const HALF_DAY = 43_200_000;

/** The meeting alert that stays until it is answered. */
export function AlertWindow({ eventId }: { eventId: string }) {
  const now = useNow(1000);
  const [event, setEvent] = useState<CalendarEvent | null>(null);
  const panel = getHost()?.panel;
  useEffect(() => {
    void flint.listEvents({ from: Date.now() - HALF_DAY, to: Date.now() + 14 * 2 * HALF_DAY }).then((r) => setEvent(r.events.find((e) => e.id === eventId) ?? null));
  }, [eventId]);
  // Nothing left to say once it is over.
  useEffect(() => { if (event && now > event.end) void panel?.hide(); }, [event, now, panel]);
  if (!event) return null;
  const url = event.conference?.url;
  return (
    <div className={styles.alert} role="alertdialog" aria-label={event.title}>
      <div className={styles.head}><div><h1>{event.title}</h1><p>{event.start > now ? `Starts ${untilText(event.start, now)}` : "Started"} · {spanText(event.start, event.end)}{event.location ? ` · ${event.location}` : ""}</p></div><IconButton label="Dismiss" onClick={() => void panel?.hide()}><X size={15} strokeWidth={1.5} /></IconButton></div>
      <div className={styles.foot}>
        <Button variant="ghost" onClick={() => void panel?.later(event.id, 5)}>In 5 min</Button>
        <Button variant="ghost" onClick={() => { void panel?.open("calendar", JSON.stringify({ at: event.start, id: event.id })); void panel?.hide(); }}>Details</Button>
        {url ? <Button variant="primary" icon={<Video size={15} strokeWidth={1.5} />} onClick={() => { openExternal(url); void panel?.hide(); }}>Join</Button> : <Button variant="primary" onClick={() => void panel?.hide()}>OK</Button>}
      </div>
    </div>
  );
}
