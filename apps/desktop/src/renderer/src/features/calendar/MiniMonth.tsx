import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import clsx from "clsx";
import type { CalendarEvent } from "@flint/core";
import { IconButton } from "../../ui";
import { addDays, addMonths, daysOf, dayText, range, weekNumber, weekOf, weeksOf } from "./dates";
import { colorVar } from "./look";
import styles from "./MiniMonth.module.css";

const DOTS = 3;

/** A small month with a dot for each calendar that has something that day. Arrow keys move by day and week. */
export function MiniMonth({ day, today, first, events, colors, onPick, folded, weekNumbers, markers = [], days: inView, onDouble }: {
  day: string; today: string; first: number; events: CalendarEvent[]; colors: Map<string, string>; onPick: (day: string) => void;
  /** Only the chosen day's week. */
  folded?: boolean; weekNumbers?: boolean; markers?: { date: string; label: string }[];
  /** Days the main view shows. */
  days?: string[]; onDouble?: (day: string) => void;
}) {
  // The month on show follows the chosen day until the arrows move it.
  const [shown, setShown] = useState({ month: day, day });
  if (shown.day !== day) setShown({ month: day, day });
  const month = shown.month;
  const box = useRef<HTMLDivElement>(null);
  const weeks = useMemo(() => (folded ? [weekOf(day, first)] : weeksOf(month, first)), [folded, day, month, first]);
  const dots = useMemo(() => {
    const [from, to] = [weeks[0]!, addDays(weeks.at(-1)!, 6)];
    const map = new Map<string, Set<string>>();
    for (const e of events) {
      const [a, b] = daysOf(e);
      if (b < from || a > to) continue;
      for (let d = a < from ? from : a; d <= b && d <= to; d = addDays(d, 1)) {
        const set = map.get(d) ?? new Set<string>();
        set.add(colors.get(e.calendarId) ?? "var(--fg-3)");
        map.set(d, set);
      }
    }
    return map;
  }, [events, weeks, colors]);
  const pick = (d: string) => { onPick(d); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-day="${d}"]`)?.focus()); };
  const key = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (by === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    pick(addDays(day, by));
  };
  const step = (by: number) => (folded ? onPick(addDays(day, by * 7)) : setShown({ month: addMonths(`${month.slice(0, 8)}01`, by), day }));
  return (
    <div ref={box} className={clsx(styles.mini, weekNumbers && styles.numbered)}>
      <div className={styles.head}>
        <span className={styles.name}>{dayText(month, { month: "long" })} <span>{month.slice(0, 4)}</span></span>
        <IconButton label={folded ? "Previous week" : "Previous month"} onClick={() => step(-1)}><ChevronLeft size={15} strokeWidth={1.5} /></IconButton>
        <IconButton label={folded ? "Next week" : "Next month"} onClick={() => step(1)}><ChevronRight size={15} strokeWidth={1.5} /></IconButton>
      </div>
      <div className={styles.days} role="group" aria-label="Pick a day" onKeyDown={key}>
        {range(weeks[0]!, 7).map((d) => <span key={`n${d}`} className={styles.weekday}>{dayText(d, { weekday: "narrow" })}</span>)}
        {weeks.map((w) => range(w, 7).map((d, i) => {
          const marker = markers.find((m) => m.date === d);
          return (
            <button
              key={d} type="button" data-day={d} data-week={weekNumbers && i === 0 ? weekNumber(addDays(d, 3)) : undefined} tabIndex={d === day || (i === 0 && w === weeks[0] && !weeks.some((x) => day >= x && day <= addDays(x, 6))) ? 0 : -1}
              aria-label={`${dayText(d)}${marker ? `, ${marker.label}` : ""}`} aria-pressed={d === day} title={marker?.label}
              className={clsx(styles.day, !folded && d.slice(0, 7) !== month.slice(0, 7) && styles.outside, d === today && styles.today, d === day && styles.picked, inView?.includes(d) && inView.length > 1 && styles.inView, marker && styles.marked)}
              onClick={() => onPick(d)} onDoubleClick={() => onDouble?.(d)}
            >
              <span>{Number(d.slice(8))}</span>
              <span className={styles.dots} aria-hidden="true">{[...(dots.get(d) ?? [])].slice(0, DOTS).map((c) => <i key={c} style={colorVar(c)} />)}</span>
            </button>
          );
        }))}
      </div>
    </div>
  );
}
