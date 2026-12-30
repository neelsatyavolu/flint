import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import clsx from "clsx";
import type { CalendarInfo } from "@flint/core";
import { Input, Toggle } from "../../ui";
import { ALERT_CHOICES, alertsText, alertText, toggleAlert } from "./alerts";
import { at, dayOf, lengthText, timeText } from "./dates";
import { colorVar } from "./look";
import { MiniMonth } from "./MiniMonth";
import { readTime } from "./quick";
import { choiceOf, endingOn, lastDayOf, repeatChoices } from "./repeat";
import styles from "./ComposerPicks.module.css";

const NONE = new Map<string, string>();
const STEP = 30;
const LENGTHS = [15, 30, 45, 60, 90, 120];

/** One choice in a picker. */
function Choice({ on, children, onPick }: { on: boolean; children: ReactNode; onPick: () => void }) {
  return <button type="button" role="option" aria-selected={on} className={clsx(styles.choice, on && styles.chosen)} onClick={onPick}>{children}{on ? <Check size={14} strokeWidth={2} /> : null}</button>;
}

export function DatePick({ day, last, first, allDay, single, onDay, onLast, onAllDay }: { day: string; last: string; first: number; allDay: boolean; /** A reminder has no end. */ single: boolean; onDay: (d: string) => void; onLast: (d: string) => void; onAllDay: (on: boolean) => void }) {
  return (
    <div className={styles.date}>
      <MiniMonth day={day} today={dayOf(Date.now())} first={first} events={[]} colors={NONE} onPick={onDay} />
      <div className={styles.rows}>
        <label>{single ? "No time" : "All day"}<Toggle label={single ? "No time" : "All day"} checked={allDay} onChange={onAllDay} /></label>
        {single ? null : <label>Ends<Input type="date" aria-label="Ends on" value={last} min={day} onChange={(e) => onLast(e.target.value)} /></label>}
      </div>
    </div>
  );
}

/** Half hours to pick from, or any time typed. */
export function TimePick({ start, length, single, onPick, onAllDay }: { start: number | null; length: number; single: boolean; onPick: (minutes: number, length: number, done: boolean) => void; onAllDay: () => void }) {
  const [text, setText] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const typed = text.trim() ? readTime(text, length) : null;
  const today = dayOf(Date.now());
  const near = start === null ? 540 : Math.floor(start / STEP) * STEP;
  useEffect(() => { const el = list.current; const row = el?.querySelector<HTMLElement>(`[data-at="${near}"]`); if (el && row) el.scrollTop = row.offsetTop - el.clientHeight / 2 + row.offsetHeight / 2; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={styles.time}>
      <input className={styles.type} value={text} placeholder={single ? "Type a time, like 3:15" : "Type a time, like 3 to 4:15"} aria-label="Type a time" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && typed) { e.preventDefault(); onPick(typed.minutes, typed.length, true); } }} />
      {typed ? <Choice on={false} onPick={() => onPick(typed.minutes, typed.length, true)}>{timeText(at(today, typed.minutes))}{single ? "" : ` – ${timeText(at(today, typed.minutes + typed.length))}`}</Choice> : text.trim() ? <p className={styles.none}>That isn't a time.</p> : (
        <div ref={list} className={styles.hours} role="listbox" aria-label="Starts at">
          {Array.from({ length: 1440 / STEP }, (_, i) => i * STEP).map((m) => <div key={m} data-at={m}><Choice on={m === start} onPick={() => onPick(m, length, single)}>{timeText(at(today, m))}</Choice></div>)}
        </div>
      )}
      <div className={styles.lengths} role="group" aria-label={single ? "Time" : "Length"}>
        {single ? null : LENGTHS.map((l) => <button key={l} type="button" aria-pressed={start !== null && l === length} onClick={() => onPick(start ?? 540, l, start !== null)}>{lengthText(l)}</button>)}
        <button type="button" aria-pressed={start === null} onClick={onAllDay}>{single ? "No time" : "All day"}</button>
      </div>
    </div>
  );
}

export function RepeatPick({ rule, day, allDay, custom, onChange }: { rule: string | null; day: string; allDay: boolean; custom: string | null; onChange: (rule: string | null, done: boolean) => void }) {
  const choices = repeatChoices(day);
  const value = choiceOf(rule, day);
  const last = lastDayOf(rule);
  return (
    <div>
      <div role="listbox" aria-label="Repeats">
        {choices.map((c) => <Choice key={c.value} on={c.value === value} onPick={() => onChange(c.value ? endingOn(c.value, last, allDay) : null, true)}>{c.label}</Choice>)}
        {value && !choices.some((c) => c.value === value) ? <Choice on onPick={() => undefined}>{custom ?? "Custom repeat"}</Choice> : null}
      </div>
      {rule ? <div className={styles.rows}><label>Until<Input type="date" aria-label="Repeats until" min={day} value={last ?? ""} onChange={(e) => onChange(endingOn(rule, e.target.value || null, allDay), false)} /></label></div> : null}
    </div>
  );
}

export function AlertPick({ value, usual, onChange }: { value: number[] | null; /** What null means. */ usual: readonly number[]; onChange: (next: number[] | null) => void }) {
  const on = value ?? [];
  const all = useMemo(() => [...new Set([...ALERT_CHOICES, ...on])].sort((a, b) => a - b), [on]);
  return (
    <div role="listbox" aria-label="Alerts" aria-multiselectable="true">
      <Choice on={value === null} onPick={() => onChange(null)}><span>Usual<small className={styles.usual}>{alertsText(usual)}</small></span></Choice>
      <Choice on={value !== null && on.length === 0} onPick={() => onChange([])}>None</Choice>
      {all.map((m) => <Choice key={m} on={on.includes(m)} onPick={() => onChange(toggleAlert(on, m))}>{alertText(m)}</Choice>)}
    </div>
  );
}

export function CalendarPick({ calendars, value, onPick }: { calendars: CalendarInfo[]; value: string; onPick: (c: CalendarInfo) => void }) {
  return (
    <div role="listbox" aria-label="Calendar">
      {calendars.map((c) => <Choice key={c.id} on={c.id === value} onPick={() => onPick(c)}><i className={styles.color} style={colorVar(c.color)} /><span className={styles.name}>{c.name}</span>{c.name === c.sourceName ? null : <small>{c.sourceName}</small>}</Choice>)}
    </div>
  );
}
