import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import clsx from "clsx";
import type { CalendarEvent } from "@flint/core";
import { SPRING_MS, useGlide } from "../../lib/motion";
import { IconButton } from "../../ui";
import { addDays, addMonths, daysOf, dayText, range, weekNumber, weeksOf } from "./dates";
import { colorVar } from "./look";
import styles from "./MiniMonth.module.css";

const DOTS = 3;
const monthOf = (day: string): string => `${day.slice(0, 8)}01`;

/**
 * A small month with a dot for each calendar that has something that day. Arrow keys move by day and week. Another month
 * slides in from the side it lies on; folding it to one week slides the other weeks away behind it.
 */
export function MiniMonth({ day, today, first, events, colors, onPick, folded = false, onFold, large, plain, actions, weekNumbers, markers = [], days: inView, onDouble }: {
  day: string; today: string; first: number; events: CalendarEvent[]; colors: Map<string, string>; onPick: (day: string) => void;
  /** Only the chosen day's week. */
  folded?: boolean; onFold?: () => void;
  /** Taller rows and a bigger name, for the menu bar panel. */
  large?: boolean;
  /** Only the name and the arrows, which then move by day. */
  plain?: boolean;
  /** Buttons after the arrows. */
  actions?: ReactNode;
  weekNumbers?: boolean; markers?: { date: string; label: string }[];
  /** Days the main view shows. */
  days?: string[]; onDouble?: (day: string) => void;
}) {
  // The month on show follows the chosen day until the arrows move it.
  const [shown, setShown] = useState({ month: monthOf(day), day });
  if (shown.day !== day) setShown({ month: monthOf(day), day });
  const month = folded || plain ? monthOf(day) : shown.month;
  const [page, setPage] = useState<{ month: string; gone: string | null; goneAt: number; by: number }>({ month, gone: null, goneAt: 0, by: 0 });
  const lastAt = useRef(0);
  if (page.month !== month) setPage({ month, gone: page.month, goneAt: lastAt.current, by: month > page.month ? 1 : -1 });
  useEffect(() => {
    if (!page.gone) return;
    const t = setTimeout(() => setPage((p) => ({ ...p, gone: null })), SPRING_MS);
    return () => clearTimeout(t);
  }, [page.gone, page.month]);

  const box = useRef<HTMLDivElement>(null);
  useGlide(box, 'button[aria-pressed="true"] > span:first-child');
  const weeks = useMemo(() => weeksOf(month, first), [month, first]);
  const row = Math.max(0, weeks.findIndex((w) => day >= w && day <= addDays(w, 6)));
  useEffect(() => { lastAt.current = folded ? row : 0; });
  const dots = useMemo(() => {
    const [from, to] = [weeksOf(page.gone && page.gone < month ? page.gone : month, first)[0]!, addDays(weeksOf(page.gone && page.gone > month ? page.gone : month, first).at(-1)!, 6)];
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
  }, [events, month, page.gone, first, colors]);

  const pick = (d: string) => { onPick(d); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`button[data-day="${d}"]`)?.focus()); };
  const key = (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (by === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    pick(addDays(day, by));
  };
  const step = (by: number) => (plain ? onPick(addDays(day, by)) : folded ? onPick(addDays(day, by * 7)) : setShown({ month: addMonths(month, by), day }));
  const unit = plain ? "day" : folded ? "week" : "month";
  const reachable = weeks.some((w) => day >= w && day <= addDays(w, 6));
  const face = (d: string, m: string) => (
    <><span>{Number(d.slice(8))}</span><span className={styles.dots} aria-hidden="true">{d.slice(0, 7) === m.slice(0, 7) || folded ? [...(dots.get(d) ?? [])].slice(0, DOTS).map((c) => <i key={c} style={colorVar(c)} />) : null}</span></>
  );
  const look = (d: string, m: string) => clsx(styles.day, !folded && d.slice(0, 7) !== m.slice(0, 7) && styles.outside, d === today && styles.today, inView?.includes(d) && inView.length > 1 && styles.inView, markers.some((x) => x.date === d) && styles.marked);
  const name = plain ? <>{dayText(day, { month: "short", day: "numeric" })} <span>{dayText(day, { weekday: "short" })}</span></> : <>{dayText(month, { month: large ? "short" : "long" })} <span>{month.slice(0, 4)}</span></>;

  return (
    <div ref={box} className={clsx(styles.mini, large && styles.large, weekNumbers && styles.numbered)} style={{ "--by": page.by, "--rows": folded ? 1 : weeks.length, "--at": folded ? row : 0 } as CSSProperties}>
      <div className={styles.head}>
        {onFold && !plain ? (
          <button type="button" className={clsx(styles.name, styles.folder)} aria-expanded={!folded} aria-label={`${dayText(month, { month: "long", year: "numeric" })}, ${folded ? "show the month" : "show only the week"}`} onClick={onFold}><b key={month} className={styles.turn}>{name}</b><ChevronUp size={13} strokeWidth={1.75} /></button>
        ) : <span className={styles.name}><b key={plain ? day : month} className={styles.turn}>{name}</b></span>}
        <IconButton label={`Previous ${unit}`} onClick={() => step(-1)}><ChevronLeft size={15} strokeWidth={1.5} /></IconButton>
        <IconButton label={`Next ${unit}`} onClick={() => step(1)}><ChevronRight size={15} strokeWidth={1.5} /></IconButton>
        {actions}
      </div>
      {plain ? null : (
        <>
          <div className={styles.names} aria-hidden="true">{range(weeks[0]!, 7).map((d) => <span key={d}>{dayText(d, { weekday: "narrow" })}</span>)}</div>
          <div className={styles.window} role="group" aria-label="Pick a day" onKeyDown={key}>
            <div key={month} className={clsx(styles.page, page.by !== 0 && styles.enter)}>
              <div className={styles.weeks}>
                {weeks.map((w, n) => (
                  <div key={w} className={styles.week} inert={(folded && n !== row) || undefined} data-week={weekNumbers ? weekNumber(addDays(w, 3)) : undefined}>
                    {range(w, 7).map((d) => {
                      const marker = markers.find((m) => m.date === d);
                      return (
                        <button key={d} type="button" data-day={d} tabIndex={d === day || (!reachable && d === weeks[0]) ? 0 : -1} aria-label={`${dayText(d)}${marker ? `, ${marker.label}` : ""}`} aria-current={d === today ? "date" : undefined} aria-pressed={d === day} title={marker?.label} className={look(d, month)} onClick={() => onPick(d)} onDoubleClick={() => onDouble?.(d)}>{face(d, month)}</button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
            {page.gone ? (
              <div key={`gone${page.gone}`} className={clsx(styles.page, styles.leave)} aria-hidden="true"><div className={styles.weeks} style={{ "--at": page.goneAt } as CSSProperties}>{weeksOf(page.gone, first).map((w) => <div key={w} className={styles.week}>{range(w, 7).map((d) => <div key={d} className={look(d, page.gone!)}>{face(d, page.gone!)}</div>)}</div>)}</div></div>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
