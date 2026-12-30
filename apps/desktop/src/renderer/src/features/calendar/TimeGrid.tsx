import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import clsx from "clsx";
import type { CalendarEvent, CalendarReminder } from "@flint/core";
import { useNow } from "../home/useNow";
import { addDays, at, dayOf, dayText, isBar, minutesOf, placeDay, placeRow, spanText, timeText } from "./dates";
import { colorVar, TONE_TEXT, toneOf } from "./look";
import styles from "./TimeGrid.module.css";

const HOUR = 52;
const SNAP = 15;
const DAY_MIN = 1440;
const START_AT = 7.5;
const LANES_FOLDED = 3;
const y = (minutes: number): number => (minutes / 60) * HOUR;
const snap = (minutes: number): number => Math.round(minutes / SNAP) * SNAP;

type Drag = { kind: "new" | "move" | "end"; event: CalendarEvent | null; day: number; top: number; bottom: number; /** Where in the block it was picked up. */ grip: number; from: number; moved: boolean };
export type GridProps = {
  days: string[];
  events: CalendarEvent[];
  reminders: CalendarReminder[];
  colors: Map<string, string>;
  openId: string | null;
  /** A new event being written, drawn in place. */
  ghost: { start: number; end: number; title: string; color: string | undefined } | null;
  onOpen: (e: CalendarEvent) => void;
  onEdit: (e: CalendarEvent) => void;
  onCreate: (when: { start: number; end: number } | { startDate: string; endDate: string }) => void;
  onMove: (e: CalendarEvent, start: number, end: number) => void;
  onDay: (day: string) => void;
  onCheck: (r: CalendarReminder, done: boolean) => void;
  zone: { label: string; hourOf: (at: number) => string } | null;
};

/** One or more days against the clock. Drag on empty space to make an event, on an event to move it, on its foot to stretch it. */
export function TimeGrid({ days, events, reminders, colors, openId, ghost, onOpen, onEdit, onCreate, onMove, onDay, onCheck, zone }: GridProps) {
  const now = useNow();
  const today = dayOf(now);
  const scroll = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const live = useRef<Drag | null>(null);
  const [allLanes, setAllLanes] = useState(false);
  const [barHeight, setBarHeight] = useState(0);

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    setBarHeight(el.offsetWidth - el.clientWidth);
    // Opens on the working day, or a little above "now" when that is outside it.
    const n = days.includes(today) ? minutesOf(Date.now()) / 60 : START_AT;
    el.scrollTop = y((n < START_AT || n > 17 ? Math.max(0, n - 2) : START_AT) * 60);
    // Only when the page opens: moving between weeks keeps the place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lanes = useMemo(() => placeRow(events.filter(isBar), days), [events, days]);
  const laneCount = Math.max(0, ...lanes.map((l) => l.lane + 1));
  const folded = !allLanes && laneCount > LANES_FOLDED;
  const placed = useMemo(() => days.map((d) => placeDay(events, d)), [events, days]);
  const dueOn = (day: string) => reminders.filter((r) => r.due !== null && !r.done && dayOf(r.due) === day);

  const put = (d: Drag | null) => { live.current = d; setDrag(d); };
  const place = (e: { clientX: number; clientY: number }): { day: number; minutes: number } => {
    const box = body.current!.getBoundingClientRect();
    return { day: Math.min(days.length - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * days.length))), minutes: Math.min(DAY_MIN, Math.max(0, ((e.clientY - box.top) / HOUR) * 60)) };
  };

  const begin = (e: ReactPointerEvent, kind: Drag["kind"], event: CalendarEvent | null) => {
    if (e.button !== 0) return;
    const p = place(e);
    const day = event ? days.indexOf(dayOf(event.start)) : p.day;
    const top = event ? minutesOf(event.start) : Math.floor(p.minutes / 30) * 30;
    const bottom = event ? top + (event.end - event.start) / 60_000 : top + 30;
    const held: Drag = { kind, event, day, top, bottom, grip: p.minutes - top, from: p.minutes, moved: false };
    live.current = held;
    const startX = e.clientX, startY = e.clientY;
    let frame = 0;
    let last = { clientX: e.clientX, clientY: e.clientY };
    const update = () => {
      const d = live.current;
      if (!d) return;
      if (!d.moved && Math.hypot(last.clientX - startX, last.clientY - startY) < 4) return;
      const q = place(last);
      if (kind === "new") {
        const [a, b] = [Math.min(held.from, q.minutes), Math.max(held.from, q.minutes)];
        const first = Math.floor(a / SNAP) * SNAP;
        put({ ...d, moved: true, top: first, bottom: Math.max(first + SNAP, Math.ceil(b / SNAP) * SNAP) });
      } else if (kind === "end") put({ ...d, moved: true, bottom: Math.max(d.top + SNAP, snap(q.minutes)) });
      else {
        const length = held.bottom - held.top;
        const next = Math.min(DAY_MIN - SNAP, Math.max(0, snap(q.minutes - held.grip)));
        put({ ...d, moved: true, day: q.day, top: next, bottom: next + length });
      }
    };
    // Near the top or bottom edge the page scrolls along with the drag.
    const edge = () => {
      const el = scroll.current;
      if (el && live.current?.moved) {
        const box = el.getBoundingClientRect();
        const by = last.clientY < box.top + 28 ? -8 : last.clientY > box.bottom - 28 ? 8 : 0;
        if (by) { el.scrollTop += by; update(); }
      }
      frame = requestAnimationFrame(edge);
    };
    frame = requestAnimationFrame(edge);
    const move = (m: PointerEvent) => { last = { clientX: m.clientX, clientY: m.clientY }; update(); };
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
    };
    const cancel = () => { stop(); put(null); };
    const key = (k: globalThis.KeyboardEvent) => { if (k.key === "Escape") { k.stopPropagation(); k.preventDefault(); cancel(); } };
    const up = () => {
      stop();
      const d = live.current;
      put(null);
      if (!d) return;
      const day = days[d.day]!;
      if (!event) onCreate({ start: at(day, d.top), end: at(day, d.moved ? d.bottom : d.top + 30) });
      else if (d.moved && (d.day !== held.day || d.top !== minutesOf(event.start) || d.bottom !== held.bottom)) onMove(event, at(day, d.top), kind === "end" ? at(day, d.bottom) : at(day, d.top) + (event.end - event.start));
      else if (!d.moved) onOpen(event);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    e.preventDefault();
    (e.currentTarget as HTMLElement).focus?.({ preventScroll: true });
  };

  const nudge = (e: KeyboardEvent, event: CalendarEvent) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(event); return; }
    if (!event.editable || !e.altKey) return;
    const by = { ArrowUp: -SNAP, ArrowDown: SNAP }[e.key];
    const days_ = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (by === undefined && days_ === undefined) return;
    e.preventDefault();
    const start = at(addDays(dayOf(event.start), days_ ?? 0), minutesOf(event.start) + (by ?? 0));
    onMove(event, start, start + (event.end - event.start));
  };

  const minutesNow = minutesOf(now);
  return (
    <div className={styles.grid}>
      <div className={styles.head} style={{ paddingRight: barHeight }}>
        <div className={styles.corner}>{zone ? <span className={styles.zone}>{zone.label}</span> : null}</div>
        {days.map((d) => (
          <button key={d} type="button" className={clsx(styles.day, d === today && styles.today)} aria-current={d === today ? "date" : undefined} aria-label={dayText(d)} onClick={() => onDay(d)}>
            <span>{dayText(d, { weekday: "short" })}</span>
            <span className={styles.num}>{Number(d.slice(8))}</span>
          </button>
        ))}
      </div>
      <div className={styles.bars} style={{ paddingRight: barHeight }}>
        <div className={styles.corner}>
          {laneCount > LANES_FOLDED ? <button type="button" className={styles.fold} aria-expanded={allLanes} onClick={() => setAllLanes((v) => !v)}>{allLanes ? "Less" : `+${laneCount - LANES_FOLDED + 1}`}</button> : <span className={styles.zone}>all day</span>}
        </div>
        <div className={styles.lanes} style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
          {days.map((d, i) => <button key={d} type="button" tabIndex={-1} aria-label={`New all-day event on ${dayText(d)}`} className={styles.barCell} style={{ gridColumn: i + 1 }} onClick={() => onCreate({ startDate: d, endDate: addDays(d, 1) })} />)}
          {lanes.filter((l) => !folded || l.lane < LANES_FOLDED - 1).map((l) => (
            <button
              key={l.event.id} type="button" className={clsx(styles.bar, styles[toneOf(l.event)], openId === l.event.id && styles.open, l.before && styles.before, l.after && styles.after)}
              style={{ ...colorVar(colors.get(l.event.calendarId)), gridColumn: `${l.from + 1} / ${l.to + 2}`, gridRow: l.lane + 1 }} onClick={() => onOpen(l.event)} onDoubleClick={() => onEdit(l.event)} data-event={l.event.id}
            >{l.event.title}</button>
          ))}
          {days.map((d, i) => {
            const due = dueOn(d);
            return due.length ? (
              <div key={`r${d}`} className={styles.due} style={{ gridColumn: i + 1, gridRow: `${(folded ? LANES_FOLDED - 1 : laneCount) + 1} / span ${Math.min(3, due.length)}` }}>
                {due.slice(0, 2).map((r) => <button key={r.id} type="button" className={styles.reminder} style={colorVar(colors.get(r.calendarId))} aria-label={`Check off ${r.title}`} onClick={() => onCheck(r, true)}><i /><span>{r.title}</span></button>)}
                {due.length > 2 ? <span className={styles.more}>{due.length - 2} more to do</span> : null}
              </div>
            ) : null;
          })}
        </div>
      </div>
      <div ref={scroll} className={styles.scroll}>
        <div className={styles.hours} style={{ height: y(DAY_MIN) }}>
          {Array.from({ length: 23 }, (_, i) => i + 1).map((h) => (
            <span key={h} className={clsx(styles.hour, days.includes(today) && Math.abs(h * 60 - minutesNow) < 12 && styles.hidden)} style={{ top: y(h * 60) }}>
              {timeText(at(days[0]!, h * 60))}{zone ? <small>{zone.hourOf(at(days[0]!, h * 60))}</small> : null}
            </span>
          ))}
          {days.includes(today) ? <span className={clsx(styles.hour, styles.nowText)} style={{ top: y(minutesNow) }}>{timeText(now)}</span> : null}
        </div>
        <div ref={body} className={clsx(styles.body, drag?.moved && styles.dragging)} style={{ height: y(DAY_MIN), gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
          {days.map((d, i) => (
            <div key={d} className={clsx(styles.column, d === today && styles.columnToday)} onPointerDown={(e) => { if (e.target === e.currentTarget) begin(e, "new", null); }}>
              {placed[i]!.map(({ event: e, top, bottom, column, columns }) => {
                const short = bottom - top <= 30;
                const tone = toneOf(e);
                // The part of a night event after midnight only opens it.
                const movable = e.editable && dayOf(e.start) === d;
                return (
                  <div
                    key={e.id} role="button" tabIndex={0} data-event={e.id}
                    aria-label={`${e.title}, ${spanText(e.start, e.end)}${TONE_TEXT[tone]}`}
                    className={clsx(styles.event, styles[tone], short && styles.short, columns > 1 && styles.beside, e.end < now && styles.past, openId === e.id && styles.open, drag?.moved && drag.event?.id === e.id && styles.held, !e.editable && styles.fixed)}
                    style={{ ...colorVar(colors.get(e.calendarId)), top: y(top) + 1, height: Math.max(18, y(bottom - top) - 2), left: `calc(${(column / columns) * 100}% + 1px)`, width: `calc(${100 / columns}% - 3px)` }}
                    onPointerDown={(p) => { p.stopPropagation(); if (movable) begin(p, "move", e); }}
                    onClick={() => { if (!movable) onOpen(e); }} onDoubleClick={() => onEdit(e)} onKeyDown={(k) => nudge(k, e)}
                  >
                    <span className={styles.title}>{e.title}</span>
                    <span className={styles.when}>{short ? timeText(e.start) : spanText(e.start, e.end)}</span>
                    {bottom - top >= 60 && (e.location || e.conference) ? <span className={styles.when}>{e.location ?? e.conference!.label}</span> : null}
                    {movable && dayOf(e.end - 1) === d ? <span className={styles.foot} onPointerDown={(p) => { p.stopPropagation(); begin(p, "end", e); }} /> : null}
                  </div>
                );
              })}
              {ghost && dayOf(ghost.start) === d && !drag?.moved ? (
                <div className={clsx(styles.event, styles.ghost)} style={{ ...colorVar(ghost.color), top: y(minutesOf(ghost.start)) + 1, height: Math.max(18, y((Math.min(ghost.end, at(addDays(d, 1))) - ghost.start) / 60_000) - 2), left: 1, right: 3 }}>
                  <span className={styles.title}>{ghost.title || "New event"}</span><span className={styles.when}>{spanText(ghost.start, ghost.end)}</span>
                </div>
              ) : null}
              {drag?.moved && drag.day === i ? (
                <div className={clsx(styles.event, styles.ghost, styles.live)} style={{ ...colorVar(drag.event ? colors.get(drag.event.calendarId) : ghost?.color), top: y(drag.top) + 1, height: Math.max(18, y(Math.min(DAY_MIN, drag.bottom) - drag.top) - 2), left: 1, right: 3 }}>
                  <span className={styles.title}>{drag.event?.title ?? "New event"}</span><span className={styles.when}>{spanText(at(d, drag.top), at(d, drag.bottom))}</span>
                </div>
              ) : null}
              {d === today ? <div className={styles.now} style={{ top: y(minutesNow) }} /> : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
