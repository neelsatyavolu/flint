import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Video } from "lucide-react";
import clsx from "clsx";
import type { CalendarEvent, CalendarReminder } from "@flint/core";
import { Reveal } from "../../lib/motion";
import { openExternal } from "../../lib/host";
import { dayOf, isOn, relativeDay, spanText, timeText, untilText } from "./dates";
import { colorVar, TONE_TEXT, toneOf } from "./look";
import styles from "./Agenda.module.css";

/** This many all-day events or more fold into one line. */
const ALL_DAY_FOLDS = { roomy: 3, compact: 2 };
export type AgendaProps = {
  days: string[]; now: number; events: CalendarEvent[]; reminders: CalendarReminder[]; colors: Map<string, string>; openId?: string | null; hideEmpty: boolean;
  /** Smaller rows, for the menu bar panel. */
  compact?: boolean;
  /** Leaves places out. */
  noPlaces?: boolean;
  /** Offered on an empty day. */
  onHideEmpty?: () => void;
  onOpen: (e: CalendarEvent) => void; onMenu?: (e: CalendarEvent, at: { x: number; y: number }) => void; onCheck: (r: CalendarReminder, done: boolean) => void; empty: ReactNode;
};

/** Days one under another. Today keeps what is over folded away. */
export function Agenda({ days, now, events, reminders, colors, openId, hideEmpty, compact, noPlaces, onHideEmpty, onOpen, onMenu, onCheck, empty }: AgendaProps) {
  const today = dayOf(now);
  const rows = useMemo(() => days.map((day) => {
    const on = events.filter((e) => isOn(e, day));
    return {
      day, allDay: on.filter((e) => e.allDay), timed: on.filter((e) => !e.allDay).sort((a, b) => a.start - b.start || a.end - b.end),
      due: reminders.filter((r) => r.due !== null && (dayOf(r.due) === day || (day === today && !r.done && dayOf(r.due) < today))).sort((a, b) => a.due! - b.due!),
    };
  }).filter((r) => !hideEmpty || r.day === today || r.allDay.length + r.timed.length + r.due.length > 0), [days, events, reminders, hideEmpty, today]);
  if (rows.every((r) => r.allDay.length + r.timed.length + r.due.length === 0)) return <>{empty}</>;
  return (
    <div className={clsx(styles.agenda, compact && styles.compact)}>
      {rows.map((r) => <Day key={r.day} {...{ ...r, now, today, colors, openId, compact, noPlaces, onHideEmpty, onOpen, onMenu, onCheck }} />)}
    </div>
  );
}

function Day({ day, allDay, timed, due, now, today, colors, openId, compact, noPlaces, onHideEmpty, onOpen, onMenu, onCheck }: { day: string; today: string; allDay: CalendarEvent[]; timed: CalendarEvent[]; due: CalendarReminder[] } & Pick<AgendaProps, "now" | "colors" | "openId" | "compact" | "noPlaces" | "onHideEmpty" | "onOpen" | "onMenu" | "onCheck">) {
  const over = day === today ? timed.filter((e) => e.end <= now) : [];
  const folds = allDay.length >= ALL_DAY_FOLDS[compact ? "compact" : "roomy"];
  const [showAll, setShowAll] = useState(false);
  const [showOver, setShowOver] = useState(false);
  const menu = (e: CalendarEvent) => (m: { preventDefault(): void; clientX: number; clientY: number }) => { if (onMenu) { m.preventDefault(); onMenu(e, { x: m.clientX, y: m.clientY }); } };
  const row = (e: CalendarEvent) => {
    const on = !e.allDay && e.start <= now && e.end > now;
    const soon = !on && !e.allDay && e.start > now && e.start - now < 3_600_000;
    const call = e.conference?.url;
    return (
      <div key={e.id} className={clsx(styles.row, styles[toneOf(e)], openId === e.id && styles.open, e.end <= now && !e.allDay && styles.past)} style={colorVar(colors.get(e.calendarId))} onContextMenu={menu(e)}>
        <button type="button" className={styles.main} onClick={() => onOpen(e)} data-event={e.id} aria-label={`${e.title}, ${e.allDay ? "all day" : spanText(e.start, e.end)}${TONE_TEXT[toneOf(e)]}`}>
          <i className={styles.dot} />
          <span className={styles.text}>
            <span className={styles.title}>{e.title}</span>
            <span className={styles.sub}>
              {e.allDay ? "All day" : dayOf(e.start) < day ? `until ${timeText(e.end)}` : spanText(e.start, e.end)}{e.location && !noPlaces ? <span className={styles.where}> · {e.location}</span> : null}
            </span>
          </span>
          {on ? <span className={styles.now}>Now</span> : soon ? <span className={styles.soon}>{untilText(e.start, now)}</span> : null}
        </button>
        {call && (on || soon) ? <button type="button" className={styles.join} onClick={() => openExternal(call)}><Video size={13} strokeWidth={1.75} /> Join</button> : null}
      </div>
    );
  };
  const shown = timed.filter((e) => !over.includes(e));
  return (
    <section className={styles.dayGroup} data-agenda-day={day}>
      <h3 className={styles.dayName}>{relativeDay(day, today)}</h3>
      {folds ? (
        <button type="button" className={styles.fold} aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
          <ChevronRight size={14} strokeWidth={1.75} /><span className={styles.dots} aria-hidden="true">{[...new Set(allDay.map((e) => colors.get(e.calendarId)))].slice(0, 3).map((c) => <i key={c} style={colorVar(c)} />)}</span><b>{allDay.length} all-day</b><span className={styles.names}>{allDay.map((e) => e.title).join(", ")}</span>
        </button>
      ) : null}
      <Reveal open={!folds || showAll}>{allDay.map(row)}</Reveal>
      {over.length ? <button type="button" className={styles.fold} aria-expanded={showOver} onClick={() => setShowOver((v) => !v)}><ChevronRight size={14} strokeWidth={1.75} /> {over.length} earlier</button> : null}
      <Reveal open={showOver}>{over.map(row)}</Reveal>
      {shown.map(row)}
      {due.map((r) => (
        <label key={r.id} className={clsx(styles.row, styles.todo, r.done && styles.done)} style={colorVar(colors.get(r.calendarId))}>
          <input type="checkbox" checked={r.done} onChange={(e) => onCheck(r, e.target.checked)} />
          <span className={styles.text}><span className={styles.title}>{r.title}</span>{r.dueHasTime || dayOf(r.due!) !== day ? <span className={clsx(styles.sub, r.due! < now && !r.done && styles.late)}>{dayOf(r.due!) !== day ? relativeDay(dayOf(r.due!), today) : timeText(r.due!)}</span> : null}</span>
        </label>
      ))}
      {allDay.length + timed.length + due.length === 0 ? <p className={styles.none}>Nothing planned{onHideEmpty && day !== today ? <> · <button type="button" onClick={onHideEmpty}>Hide empty days</button></> : null}</p> : shown.length + due.length === 0 && over.length > 0 ? <p className={styles.none}>Nothing more today</p> : null}
    </section>
  );
}
