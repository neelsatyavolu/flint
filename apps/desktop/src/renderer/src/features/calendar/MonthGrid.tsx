import { useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import clsx from "clsx";
import type { CalendarEvent } from "@flint/core";
import { useNow } from "../home/useNow";
import { addDays, dayOf, dayText, isBar, isOn, placeRow, range, timeText, weekNumber, weeksOf } from "./dates";
import { colorVar, TONE_TEXT, toneOf } from "./look";
import styles from "./MonthGrid.module.css";

const LINE = 22;
const HEAD = 30;

/** A month as weeks. Drag an event to another day; press an empty day to make one. */
export function MonthGrid({ day, first, events, colors, openId, weekNumbers, onOpen, onEdit, onCreate, onMoveDay, onDay }: {
  day: string; first: number; events: CalendarEvent[]; colors: Map<string, string>; openId: string | null; weekNumbers: boolean;
  onOpen: (e: CalendarEvent) => void; onEdit: (e: CalendarEvent) => void; onCreate: (day: string) => void; onMoveDay: (e: CalendarEvent, by: number) => void; onDay: (day: string) => void;
}) {
  const today = dayOf(useNow());
  const weeks = useMemo(() => weeksOf(day, first), [day, first]);
  const body = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(4);
  const [over, setOver] = useState<string | null>(null);
  const held = useRef<{ event: CalendarEvent; from: string } | null>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setRoom(Math.max(1, Math.floor((el.clientHeight / weeks.length - HEAD - 4) / LINE)));
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [weeks.length]);
  const drop = (e: DragEvent, to: string) => {
    e.preventDefault();
    setOver(null);
    const h = held.current;
    held.current = null;
    if (h && h.from !== to) onMoveDay(h.event, Math.round((Date.parse(to) - Date.parse(h.from)) / 86_400_000));
  };
  return (
    <div className={clsx(styles.month, weekNumbers && styles.numbered)}>
      <div className={styles.names} aria-hidden="true">{range(weeks[0]!, 7).map((d) => <span key={d}>{dayText(d, { weekday: "short" })}</span>)}</div>
      <div ref={body} className={styles.weeks}>
        {weeks.map((w) => {
          const days = range(w, 7);
          const lanes = placeRow(events, days);
          const extra = days.map((d) => lanes.filter((l) => isOn(l.event, d)).length > 0 && Math.max(...lanes.filter((l) => isOn(l.event, d)).map((l) => l.lane + 1)) > room);
          const fits = (l: (typeof lanes)[number]) => l.lane < room - 1 || (l.lane === room - 1 && !days.slice(l.from, l.to + 1).some((_, i) => extra[l.from + i]));
          return (
            <div key={w} className={styles.week}>
              {weekNumbers ? <span className={styles.weekNumber}>{weekNumber(addDays(w, 3))}</span> : null}
              {days.map((d, i) => (
                <div
                  key={d} className={clsx(styles.cell, d.slice(0, 7) !== day.slice(0, 7) && styles.outside, over === d && styles.over)} style={{ gridColumn: i + 1 }}
                  onClick={(e) => { if (e.target === e.currentTarget) onCreate(d); }} onDragOver={(e) => { if (held.current) { e.preventDefault(); if (over !== d) setOver(d); } }} onDrop={(e) => drop(e, d)}
                >
                  <button type="button" className={clsx(styles.date, d === today && styles.today)} aria-current={d === today ? "date" : undefined} aria-label={dayText(d)} onClick={() => onDay(d)}>
                    {d.endsWith("-01") && d !== today ? dayText(d, { month: "short", day: "numeric" }) : Number(d.slice(8))}
                  </button>
                </div>
              ))}
              {lanes.filter(fits).map((l) => {
                const bar = isBar(l.event);
                return (
                  <button
                    key={l.event.id} type="button" draggable={l.event.editable} data-event={l.event.id} aria-label={`${l.event.title}${bar ? "" : `, ${timeText(l.event.start)}`}${TONE_TEXT[toneOf(l.event)]}`}
                    className={clsx(styles.item, bar && styles.bar, styles[toneOf(l.event)], openId === l.event.id && styles.open, l.before && styles.before, l.after && styles.after)}
                    style={{ ...colorVar(colors.get(l.event.calendarId)), left: `${(l.from / 7) * 100}%`, width: `${((l.to - l.from + 1) / 7) * 100}%`, top: HEAD + l.lane * LINE }}
                    onDragStart={(e) => { held.current = { event: l.event, from: days[l.from]! }; e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { held.current = null; setOver(null); }}
                    onClick={() => onOpen(l.event)} onDoubleClick={() => onEdit(l.event)}
                  >
                    {bar ? null : <i />}<span className={styles.title}>{l.event.title}</span>{bar ? null : <span className={styles.time}>{timeText(l.event.start)}</span>}
                  </button>
                );
              })}
              {days.map((d, i) => {
                if (!extra[i]) return null;
                const hidden = lanes.filter((l) => !fits(l) && isOn(l.event, d)).length;
                return hidden ? <button key={`m${d}`} type="button" className={styles.more} style={{ left: `${(i / 7) * 100}%`, width: `${100 / 7}%`, top: HEAD + (room - 1) * LINE }} onClick={() => onDay(d)}>{hidden} more</button> : null;
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
