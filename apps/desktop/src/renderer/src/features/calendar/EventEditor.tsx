import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Bell, CalendarDays, Clock, CornerDownLeft, MapPin, Repeat, Users, Video, X } from "lucide-react";
import type { CalendarInfo } from "@flint/core";
import { Button, IconButton, Input, Select, TextArea, Toggle } from "../../ui";
import { RecipientField } from "../compose/RecipientField";
import { ALERT_CHOICES, alertText } from "./alerts";
import type { EventDraft } from "./calendarStore";
import { addDays, at, dayOf, daysBetween, lengthText, minutesOf } from "./dates";
import { colorVar } from "./look";
import { readQuick } from "./quick";
import { choiceOf, endingOn, lastDayOf, repeatChoices } from "./repeat";
import styles from "./EventEditor.module.css";

const I = { size: 15, strokeWidth: 1.5 } as const;
const clock = (ms: number): string => { const m = minutesOf(ms); return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
const minutesIn = (text: string): number | null => { const m = /^(\d\d):(\d\d)/.exec(text); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const Row = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => <div className={styles.row}><span className={styles.icon}>{icon}</span><div className={styles.fields}>{children}</div></div>;

/** Makes or changes an event. A new one can be typed in one line: the rest fills in from it. */
export function EventEditor({ draft, calendars, defaultMinutes, onChange, onSave, onClose }: {
  draft: EventDraft; calendars: CalendarInfo[]; defaultMinutes: number; onChange: (patch: Partial<EventDraft>) => void;
  onSave: (draft: EventDraft, notify: boolean) => Promise<boolean> | void; onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const title = useRef<HTMLInputElement>(null);
  const writable = calendars.filter((c) => c.kind === "events" && c.writable);
  const calendar = calendars.find((c) => c.id === draft.calendarId);
  const quick = useMemo(() => (draft.original ? null : readQuick(draft.title, defaultMinutes)), [draft.original, draft.title, defaultMinutes]);
  useEffect(() => { title.current?.focus(); }, [draft.id]);

  const startDay = draft.allDay ? draft.startDate! : dayOf(draft.start);
  const endDay = draft.allDay ? addDays(draft.endDate!, -1) : dayOf(draft.end);
  // The length stays when the start moves.
  const setStart = (start: number) => onChange({ start, end: start + (draft.end - draft.start) });
  const setStartDay = (day: string) => {
    if (!day) return;
    if (draft.allDay) onChange({ startDate: day, endDate: addDays(day, daysBetween(draft.startDate!, draft.endDate!)) });
    else setStart(at(day, minutesOf(draft.start)));
  };
  const setEndDay = (day: string) => { if (day) onChange(draft.allDay ? { endDate: addDays(day < startDay ? startDay : day, 1) } : { end: at(day, minutesOf(draft.end)) }); };
  const setAllDay = (allDay: boolean) => onChange(allDay ? { allDay, startDate: dayOf(draft.start), endDate: addDays(dayOf(Math.max(draft.start, draft.end - 1)), 1) }
    : { allDay, startDate: null, endDate: null, start: at(draft.startDate!, minutesOf(draft.start)), end: at(draft.startDate!, minutesOf(draft.start)) + Math.min(DAY, Math.max(900_000, draft.end - draft.start || defaultMinutes * 60_000)) });
  const wrong = draft.allDay ? null : draft.end <= draft.start ? "It ends before it starts." : null;

  const choices = repeatChoices(startDay);
  const repeat = choiceOf(draft.rrule, startDay);
  const last = lastDayOf(draft.rrule);
  const guests = draft.guests;
  const invites = guests.length > 0 && Boolean(calendar?.canInvite);
  const noInvites = guests.length > 0 && !calendar?.canInvite;
  const save = async (notify: boolean) => {
    // Enter on a line that says when: fill it in first, so it is seen before it is saved.
    if (quick) { onChange(quick.patch); return; }
    if (wrong || noInvites || saving) return;
    setSaving(true);
    await onSave(draft, notify);
    setSaving(false);
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void save(invites); };
  const alerts = draft.alerts ?? [];

  return (
    <form className={styles.editor} style={colorVar(calendar?.color)} onSubmit={submit}>
      <div className={styles.head}><h2>{draft.original ? "Edit event" : "New event"}</h2><IconButton label="Close" shortcut="Escape" onClick={onClose}><X {...I} /></IconButton></div>
      <input
        ref={title} className={styles.title} value={draft.title} placeholder={draft.original ? "Title" : "Lunch with Ana tomorrow 12:30"} aria-label="Title" onChange={(e) => onChange({ title: e.target.value })}
        onKeyDown={(e) => { if (e.key === "Tab" && !e.shiftKey && quick) { e.preventDefault(); onChange(quick.patch); } }}
      />
      {quick ? <button type="button" className={styles.quick} onClick={() => { onChange(quick.patch); title.current?.focus(); }}><span>{quick.summary}</span><CornerDownLeft size={13} strokeWidth={1.75} aria-label="Press Return to use" /></button> : null}

      <Row icon={<Clock {...I} />}>
        <div className={styles.when}>
          <Input type="date" aria-label="Starts on" value={startDay} onChange={(e) => setStartDay(e.target.value)} />
          {draft.allDay ? null : <Input type="time" aria-label="Starts at" value={clock(draft.start)} onChange={(e) => { const m = minutesIn(e.target.value); if (m !== null) setStart(at(startDay, m)); }} />}
        </div>
        <div className={styles.when}>
          <Input type="date" aria-label="Ends on" value={endDay} min={startDay} onChange={(e) => setEndDay(e.target.value)} invalid={Boolean(wrong)} />
          {draft.allDay ? null : <Input type="time" aria-label="Ends at" value={clock(draft.end)} invalid={Boolean(wrong)} onChange={(e) => { const m = minutesIn(e.target.value); if (m !== null) onChange({ end: at(endDay, m) }); }} />}
        </div>
        <div className={styles.line}><span className={wrong ? styles.wrong : styles.dim}>{wrong ?? (draft.allDay ? lengthOfDays(daysBetween(draft.startDate!, draft.endDate!)) : lengthText(Math.round((draft.end - draft.start) / 60_000)))}</span><label className={styles.switch}>All day <Toggle label="All day" checked={draft.allDay} onChange={setAllDay} /></label></div>
      </Row>
      <Row icon={<Repeat {...I} />}>
        <Select aria-label="Repeats" value={repeat} onChange={(e) => onChange({ rrule: e.target.value ? endingOn(e.target.value, last, draft.allDay) : null })}>
          {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          {repeat && !choices.some((c) => c.value === repeat) ? <option value={repeat}>{draft.original?.repeatText ?? "Custom repeat"}</option> : null}
        </Select>
        {draft.rrule ? <div className={styles.line}><span className={styles.dim}>Until</span><Input type="date" aria-label="Repeats until" min={startDay} value={last ?? ""} className={styles.until} onChange={(e) => onChange({ rrule: endingOn(draft.rrule!, e.target.value || null, draft.allDay) })} /></div> : null}
      </Row>
      <Row icon={<Users {...I} />}>
        <div className={styles.guests}><RecipientField compact label="" placeholder="Add guests" value={guests.map(({ name, address }) => ({ name, address }))} onChange={(next) => onChange({ guests: next.map((a) => ({ optional: guests.find((g) => g.address === a.address)?.optional ?? false, ...a })) })} /></div>
        {noInvites ? <p className={styles.wrong}>{calendar?.provider === "mac" ? "macOS doesn't let apps invite people on this calendar. Pick another one." : "This calendar can't send invitations. Pick another one."}</p> : null}
      </Row>
      {calendar?.canMeet ? <Row icon={<Video {...I} />}><label className={styles.switch}>Google Meet <Toggle label="Google Meet" checked={draft.meet} onChange={(meet) => onChange({ meet })} /></label></Row> : null}
      <Row icon={<MapPin {...I} />}><Input value={draft.location} placeholder="Place" aria-label="Place" onChange={(e) => onChange({ location: e.target.value })} /></Row>
      <Row icon={<Bell {...I} />}>
        {alerts.map((m) => <div key={m} className={styles.alert}><span>{alertText(m)}</span><IconButton label={`Remove alert ${alertText(m)}`} onClick={() => onChange({ alerts: alerts.filter((x) => x !== m) })}><X size={13} strokeWidth={1.75} /></IconButton></div>)}
        <Select aria-label="Add an alert" value="" onChange={(e) => onChange({ alerts: [...new Set([...alerts, Number(e.target.value)])].sort((a, b) => a - b) })}>
          <option value="" disabled>{draft.alerts === null ? "The calendar's usual alerts" : alerts.length ? "Add another alert" : "No alerts"}</option>
          {ALERT_CHOICES.filter((m) => !alerts.includes(m)).map((m) => <option key={m} value={m}>{alertText(m)}</option>)}
        </Select>
      </Row>
      <Row icon={<CalendarDays {...I} />}>
        {draft.original ? <span className={styles.fixed}><i />{calendar?.name}</span> : (
          <Select aria-label="Calendar" value={draft.calendarId} onChange={(e) => { const next = calendars.find((c) => c.id === e.target.value); onChange({ calendarId: e.target.value, ...(next?.canMeet ? {} : { meet: false }) }); }}>
            {writable.map((c) => <option key={c.id} value={c.id}>{c.name === c.sourceName ? c.name : `${c.name} (${c.sourceName})`}</option>)}
          </Select>
        )}
        <label className={styles.switch}>Show me as busy <Toggle label="Show me as busy" checked={draft.busy} onChange={(busy) => onChange({ busy })} /></label>
      </Row>
      <TextArea className={styles.notes} rows={4} value={draft.description} placeholder="Notes" aria-label="Notes" onChange={(e) => onChange({ description: e.target.value })} />
      <div className={styles.foot}>
        {invites && !draft.original && calendar?.provider !== "caldav" ? <Button variant="ghost" disabled={saving || Boolean(wrong)} onClick={() => void save(false)}>Don't invite yet</Button> : null}
        <Button type="submit" variant="primary" disabled={saving || Boolean(wrong) || noInvites || !draft.calendarId}>{draft.original ? "Save" : invites ? "Send invitations" : "Add event"}</Button>
      </div>
    </form>
  );
}
const DAY = 86_400_000;
const lengthOfDays = (n: number): string => `${n} ${n === 1 ? "day" : "days"}`;
