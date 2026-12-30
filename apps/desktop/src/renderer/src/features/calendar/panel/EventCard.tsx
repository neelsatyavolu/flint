import { useEffect, useLayoutEffect, useRef, useState } from "react";
import clsx from "clsx";
import { DEFAULT_CALENDAR_SETTINGS } from "@flint/core/calendar/types";
import type { CardPlace, CardTarget } from "../../../../../preload/event-card";
import { getHost } from "../../../lib/host";
import { useSettings } from "../../../lib/hooks";
import { useNow } from "../../home/useNow";
import { ensureDays, newDraft, startCalendar, useCalendar, type EventDraft } from "../calendarStore";
import { at, dayOf, firstWeekday } from "../dates";
import { Composer } from "../Composer";
import { EventDetails } from "../EventDetails";
import { useCalendarActions } from "../useCalendarActions";
import styles from "./EventCard.module.css";

const host = () => getHost()?.panel;
type EventTarget = Extract<CardTarget, { kind: "event" }>;
/** Without the app around it, the address says what to show. */
const fromUrl = (): CardTarget | null => {
  const q = new URLSearchParams(window.location.search);
  const id = q.get("event");
  return id ? { kind: "event", id, start: Number(q.get("at")) || Date.now(), y: 0 } : q.has("new") ? { kind: "compose", draft: newDraft({}, DEFAULT_CALENDAR_SETTINGS) } : null;
};

/** The window that goes with the menu bar panel: an event's details beside it, or a new event over it. */
export function CardWindow() {
  const [target, setTarget] = useState<CardTarget | null>(fromUrl);
  const [leaving, setLeaving] = useState(false);
  /** Each opening starts afresh, also of the same event. */
  const [turn, setTurn] = useState(0);
  useEffect(() => startCalendar(), []);
  // Kept while it fades out.
  useEffect(() => host()?.onCard((next) => { setLeaving(!next); if (next) { setTarget(next); setTurn((n) => n + 1); } }), []);
  const day = dayOf(target?.kind === "event" ? target.start : Date.now());
  useEffect(() => { ensureDays(day, day); }, [day]);
  if (target?.kind === "event") return <EventCard key={turn} target={target} leaving={leaving} />;
  return target && !leaving ? <Compose key={turn} draft={target.draft as EventDraft} /> : null;
}

function Compose({ draft: first }: { draft: EventDraft }) {
  const [draft, setDraft] = useState(first);
  const [placed, setPlaced] = useState(!host());
  const { calendars, ready } = useCalendar((c) => c);
  const { settings } = useSettings();
  const prefs = settings?.calendar;
  // The window is put in place first, so the card is seen rising.
  const go = ready && Boolean(prefs);
  useEffect(() => { if (go) void host()?.fit(1).then(() => setPlaced(true)); }, [go]);
  const act = (action: "close" | "save" | "remind", what: unknown = "") => void host()?.act(action, JSON.stringify(what));
  return (
    <div data-event-card>
      {go && placed ? <Composer floating draft={draft} calendars={calendars} first={firstWeekday(prefs!.weekStart)} usualAlerts={prefs!.alertMinutes} onChange={(p) => setDraft((d) => ({ ...d, ...p }))} onSave={(d, notify) => act("save", { draft: d, notify })} onRemind={(reminder, d) => act("remind", { reminder, draft: d })} onClose={() => act("close")} /> : null}
    </div>
  );
}

/** One event's details beside the menu bar panel, with an arrow at its row. A window of its own: editing and deleting happen in the panel. */
function EventCard({ target, leaving }: { target: EventTarget; leaving: boolean }) {
  const [place, setPlace] = useState<(CardPlace & { of: EventTarget }) | null>(null);
  const { calendars, events, loaded, ready } = useCalendar((c) => c);
  const { settings } = useSettings();
  const actions = useCalendarActions();
  const now = useNow();
  const card = useRef<HTMLDivElement>(null);
  const event = events.find((e) => e.id === target.id);

  // Deleted somewhere else meanwhile.
  const gone = Boolean(!leaving && ready && !event && loaded && loaded.from <= target.start && loaded.to > target.start);
  useEffect(() => { if (gone) void host()?.act("close", target.id); }, [gone, target]);

  const drawn = Boolean(event);
  useLayoutEffect(() => {
    const el = card.current;
    if (!el || leaving) return;
    let live = true;
    let last = -1;
    const fit = () => {
      const body = el.querySelector<HTMLElement>("[data-scroll]");
      const height = Math.ceil(el.offsetHeight + (body ? body.scrollHeight - body.clientHeight : 0));
      if (height === last) return;
      last = height;
      const placed = host()?.fit(height) ?? Promise.resolve<CardPlace>({ arrow: 120, side: "right" });
      void placed.then((p) => { if (live && p) setPlace({ ...p, of: target }); });
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    el.querySelectorAll("[data-scroll] > *").forEach((x) => watch.observe(x));
    return () => { live = false; watch.disconnect(); };
  }, [target, drawn, leaving]);

  if (!event) return null;
  const shown = place?.of === target ? place : null;
  const act = (action: "close" | "edit" | "delete") => void host()?.act(action, event.id);
  return (
    <div className={clsx(styles.stage, shown?.side === "left" && styles.left)} style={{ "--arrow": `${shown?.arrow ?? 0}px` } as React.CSSProperties}>
      <div key={target.id} ref={card} role="dialog" aria-label={event.title} data-event-card className={clsx(styles.card, shown && styles.on, leaving && styles.leaving)} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) act("close"); }}>
        <i className={styles.arrow} />
        <EventDetails
          event={event} calendar={calendars.find((c) => c.id === event.calendarId)} now={now} usualAlerts={(settings?.calendar ?? DEFAULT_CALENDAR_SETTINGS).alertMinutes}
          onEdit={() => act("edit")} onDelete={() => act("delete")} onAnswer={(r) => void actions.answer(event, r)} onAlerts={(m) => void actions.alerts(event, m)}
          onFlint={() => void host()?.open("calendar", JSON.stringify({ at: event.allDay ? at(event.startDate!) : event.start, id: event.id }))}
          onMailGuests={(m) => void host()?.open("mail-guests", JSON.stringify(m))}
        />
      </div>
    </div>
  );
}
