import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, Clock, Link2, Undo2, Users, Video, X } from "lucide-react";
import clsx from "clsx";
import type { CalendarEvent, CalendarSettings } from "@flint/core";
import { flint } from "../../../lib/api";
import { getHost, openExternal } from "../../../lib/host";
import { chime } from "../../../lib/chime";
import { canAnimate } from "../../../lib/motion";
import { IconButton } from "../../../ui";
import { useNow } from "../../home/useNow";
import { formatAccelerator } from "../../settings/accelerator";
import { dayOf, relativeDay, timeText, untilText } from "../dates";
import { colorVar } from "../look";
import styles from "./AlertWindow.module.css";

const DAY = 86_400_000;
/** The bar leaves by itself this long after the start, or after it came up if that is later. */
const LINGER_MS = 5 * 60_000;
const LEAVE_MS = 200;
/** The spring in tokens.css. The window shrinks once the bar has. */
const FOLD_MS = 420;
const LATER = [1, 5, 10];
/** An event further off than this folds itself away after a minute. */
const FAR_MS = 60 * 60_000;
const I = { size: 15, strokeWidth: 1.5 } as const;

type Shown = { event: CalendarEvent; color: string | undefined; keys: string };
const keysOf = (c: CalendarSettings): string => (c.menuBar && c.joinShortcut ? formatAccelerator(c.joinShortcut) : "");

/** The bar at the bottom of the screen before an event. It folds into a pill, and comes back when the event starts. */
export function AlertWindow({ eventId }: { eventId: string }) {
  const now = useNow(1000);
  const [opened] = useState(() => Date.now());
  const [shown, setShown] = useState<Shown | null>(null);
  const [view, setView] = useState<"bar" | "later" | "pill">("bar");
  const [leaving, setLeaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const fold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const panel = getHost()?.panel;
  const event = shown?.event;

  const leave = (then: () => void) => { setLeaving(true); setTimeout(then, canAnimate() ? LEAVE_MS : 0); };
  const close = () => leave(() => void panel?.hide());
  const small = (on: boolean) => {
    clearTimeout(fold.current);
    setView(on ? "pill" : "bar");
    if (on) fold.current = setTimeout(() => void panel?.small(true), FOLD_MS);
    else void panel?.small(false);
  };

  useEffect(() => {
    const load = () => Promise.all([flint.listEvents({ from: Date.now() - DAY, to: Date.now() + 30 * DAY }), flint.listCalendars(), flint.getSettings()]).then(([range, calendars, settings]) => {
      const found = range.events.find((e) => e.id === eventId);
      // Deleted or moved to another calendar meanwhile: nothing to remind of.
      if (!found || found.status === "cancelled") return void panel?.hide();
      setShown({ event: found, color: calendars.find((c) => c.id === found.calendarId)?.color, keys: keysOf(settings.calendar) });
    }, () => void panel?.hide());
    void load();
    return flint.subscribe((e) => { if (e.type === "calendar") void load(); });
  }, [eventId, panel]);

  const here = Boolean(event);
  useEffect(() => { if (here && new URLSearchParams(window.location.search).has("sound")) chime(); }, [here]);
  const started = event ? now >= event.start : false;
  const over = event ? now >= Math.min(event.end, Math.max(event.start, opened) + LINGER_MS) : false;
  useEffect(() => { if (over) close(); }, [over]); // eslint-disable-line react-hooks/exhaustive-deps
  const far = event ? event.start - opened > FAR_MS : false;
  useEffect(() => { if (!far) return; const t = setTimeout(() => setView((v) => { if (v === "bar") small(true); return v; }), 60_000); return () => clearTimeout(t); }, [far]); // eslint-disable-line react-hooks/exhaustive-deps
  // Folded away, it still says so when it is time.
  useEffect(() => { if (started && view === "pill") small(false); }, [started]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1600); return () => clearTimeout(t); }, [copied]);
  if (!event) return null;

  const url = event.conference?.url;
  const others = event.guests.filter((g) => !g.isYou).length;
  const when = event.allDay ? relativeDay(event.startDate ?? dayOf(event.start), dayOf(now)) : untilText(event.start, now);
  const where = [event.allDay ? null : timeText(event.start), event.location ?? event.conference?.label].filter(Boolean).join(" · ");
  const later = (minutes: number) => leave(() => void panel?.later(event.id, minutes));
  const details = () => { void panel?.open("calendar", JSON.stringify({ at: event.start, id: event.id })); close(); };
  const toStart = (event.start - now) / 60_000;
  return (
    <div className={styles.stage}>
      <section role="alertdialog" aria-label={`${event.title}, ${when}`} className={clsx(styles.bar, view === "pill" && styles.pill, leaving && styles.leaving)} style={colorVar(shown.color)} onKeyDown={(e) => { if (e.key === "Escape") { if (view === "later") setView("bar"); else close(); } }}>
        <div className={clsx(styles.layer, view === "bar" && styles.on)} inert={view !== "bar"}>
          <button type="button" className={styles.what} title="Show in Penfold" onClick={details}>
            <span className={styles.when}><i />{when}{where ? <small>{where}</small> : null}</span>
            <span className={styles.title}><b>{event.title}</b>{others ? <small><Users size={12} strokeWidth={1.75} />{others + 1}</small> : null}</span>
          </button>
          <div className={styles.tools}>
            <IconButton label="Remind me later" className={styles.tool} onClick={() => setView("later")}><Clock {...I} /></IconButton>
            {url ? <IconButton label={copied ? "Link copied" : "Copy link"} className={styles.tool} onClick={() => void navigator.clipboard.writeText(url).then(() => setCopied(true))}>{copied ? <Check {...I} /> : <Link2 {...I} />}</IconButton> : null}
            {url ? <button type="button" className={styles.join} onClick={() => { openExternal(url); close(); }}><Video {...I} />Join{shown.keys ? <kbd>{shown.keys}</kbd> : null}</button> : null}
            <IconButton label="Make it small" className={styles.tool} onClick={() => small(true)}><ChevronDown {...I} /></IconButton>
            <IconButton label="Dismiss" className={styles.tool} onClick={close}><X {...I} /></IconButton>
          </div>
        </div>
        <div className={clsx(styles.layer, view === "later" && styles.on)} inert={view !== "later"}>
          <span className={styles.ask}>Remind me</span>
          <div className={styles.tools}>
            {LATER.map((m) => <button key={m} type="button" className={styles.choice} onClick={() => later(m)}>in {m} min</button>)}
            {toStart > 1 ? <button type="button" className={styles.choice} onClick={() => later(toStart)}>When it starts</button> : null}
            <IconButton label="Back" className={styles.tool} onClick={() => setView("bar")}><Undo2 {...I} /></IconButton>
          </div>
        </div>
        <button type="button" className={clsx(styles.layer, styles.mini, view === "pill" && styles.on)} inert={view !== "pill"} aria-label={`${event.title}, ${when}. Show`} onClick={() => small(false)}><i />{when}<ChevronUp size={14} strokeWidth={1.75} /></button>
      </section>
    </div>
  );
}
