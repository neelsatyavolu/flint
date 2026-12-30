import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { FloatingFocusManager, FloatingOverlay, FloatingPortal, useFloating } from "@floating-ui/react";
import { Bell, CalendarDays, ChevronDown, Clock, ListTodo, MapPin, Moon, Repeat, Send, TextAlignStart, UserPlus, Video, X } from "lucide-react";
import clsx from "clsx";
import type { CalendarInfo } from "@flint/core";
import { Reveal, leaveRef } from "../../lib/motion";
import { Button, IconButton, Kbd, Popover, SegmentedControl } from "../../ui";
import { RecipientField } from "../compose/RecipientField";
import { alertsText } from "./alerts";
import type { EventDraft } from "./calendarStore";
import { AlertPick, CalendarPick, DatePick, RepeatPick, TimePick } from "./ComposerPicks";
import { addDays, at, dayOf, dayText, daysBetween, minutesOf, relativeDay, spanText, timeText } from "./dates";
import { colorVar } from "./look";
import { readLine, withHand, type HandWhen, type When } from "./quick";
import { choiceOf, repeatChoices } from "./repeat";
import styles from "./Composer.module.css";

const I = { size: 14, strokeWidth: 1.6 } as const;
const SHORT: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
type Kind = "event" | "reminder";
type Field = "place" | "guests" | "notes";
type Reminder = { calendarId: string; title: string; due: number | null; dueHasTime: boolean };

type ChipProps = { icon: ReactNode; label: string; /** What the chip is about, for people who can't see its icon. */ about: string; set?: boolean; on?: boolean; onClick?: () => void };
const chip = ({ icon, label, about, set, on, onClick }: ChipProps): ReactElement<Record<string, unknown>> => (
  <button type="button" className={clsx(styles.chip, set && styles.set, on && styles.on)} aria-label={label === about ? about : `${about}: ${label}`} aria-pressed={onClick ? Boolean(set) : undefined} onClick={onClick}>{icon}<span>{label}</span></button>
);

/**
 * Makes or changes an event: one line to type in, and chips that fill in from it as you type. A chip that was set by
 * hand keeps its value, whatever the line says afterwards.
 */
export function Composer({ draft, calendars, first, floating, usualAlerts, onChange, onSave, onRemind, onClose }: {
  draft: EventDraft; calendars: CalendarInfo[]; first: number; /** In a window of its own over the menu bar panel. */ floating?: boolean; usualAlerts: readonly number[]; onChange: (patch: Partial<EventDraft>) => void;
  onSave: (draft: EventDraft, notify: boolean) => Promise<boolean> | void; onRemind: (r: Reminder, draft: EventDraft) => void; onClose: () => void;
}) {
  const editing = draft.original !== null;
  // The draft as it was opened: what the chips fall back to when the words that set them are deleted.
  const [base] = useState(draft);
  const reads = !editing && base.title === "";
  const [text, setText] = useState(draft.title);
  const [byHand, setByHand] = useState<Partial<EventDraft>>({});
  const [when, setWhen] = useState<HandWhen>({});
  const [kind, setKind] = useState<Kind>(draft.listId ? "reminder" : "event");
  const [field, setField] = useState<Field | null>(null);
  const [saving, setSaving] = useState(false);
  const { refs, context } = useFloating({ open: true });
  const line = useRef<HTMLTextAreaElement>(null);
  const card = useRef<HTMLElement | null>(null);

  const events = calendars.filter((c) => c.kind === "events" && c.writable);
  const lists = calendars.filter((c) => c.kind === "reminders" && c.writable);
  const [listId, setListId] = useState(draft.listId);
  const calendar = calendars.find((c) => c.id === draft.calendarId);
  const reminding = kind === "reminder" && lists.length > 0;
  const read = (words: string, asReminder: boolean) => readLine(words, base, asReminder ? lists : events, asReminder);
  const seen = useMemo(() => (reads ? read(text, reminding) : null), [reads, text, base, calendars, reminding]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = lists.find((c) => c.id === (listId ?? (reminding ? seen?.typed.calendarId : null))) ?? lists[0]!;

  const type = (next: string, asReminder = reminding) => {
    setText(next);
    if (!reads) return onChange({ title: next });
    const canMeet = (id: string) => calendars.find((c) => c.id === id)?.canMeet;
    const { allDay, start, end, startDate, endDate, rrule, location, guests, alerts, meet, calendarId } = base;
    const merged = { allDay, start, end, startDate, endDate, rrule, location, guests, alerts, meet, calendarId, ...read(next, asReminder).typed, ...(asReminder ? { calendarId } : {}), ...byHand };
    onChange({ ...merged, ...withHand(merged, when), meet: merged.meet && Boolean(canMeet(merged.calendarId)) });
  };
  const set = (patch: Partial<EventDraft>) => { setByHand((b) => ({ ...b, ...patch })); onChange(patch); };

  const startDay = draft.allDay ? draft.startDate! : dayOf(draft.start);
  const endDay = draft.allDay ? addDays(draft.endDate!, -1) : dayOf(Math.max(draft.start, draft.end - 1));
  const length = Math.max(1, Math.round((draft.end - draft.start) / 60_000));
  const pickWhen = (next: HandWhen) => { setWhen(next); onChange(withHand(draft, next)); };
  const setWhole = (w: When) => pickWhen({ whole: w });
  const setDay = (day: string) => (when.whole ? setWhole(withHand(draft, { day })) : pickWhen({ ...when, day }));
  const setTime = (minutes: number, mins: number) => pickWhen({ day: when.whole ? startDay : when.day, time: { minutes, length: mins } });
  const setLastDay = (day: string) => {
    if (!day) return;
    if (draft.allDay) return setWhole({ allDay: true, startDate: startDay, endDate: addDays(day < startDay ? startDay : day, 1), start: draft.start, end: draft.end });
    const end = at(day, minutesOf(draft.end));
    setWhole({ allDay: false, startDate: null, endDate: null, start: draft.start, end: end > draft.start ? end : at(addDays(startDay, 1), minutesOf(draft.end)) });
  };
  const setAllDay = (allDay: boolean) => (allDay ? pickWhen({ day: when.whole ? startDay : when.day, time: "none" }) : setTime(minutesOf(draft.start), Math.min(1440, length)));

  const today = dayOf(Date.now());
  const dated = editing || base.chosen || Object.keys(when).length > 0 || Boolean(seen?.dated);
  const near = Math.abs(daysBetween(today, startDay)) < 2;
  const dateLabel = startDay !== endDay ? `${dayText(startDay, { month: "short", day: "numeric" })} – ${dayText(endDay, { month: "short", day: "numeric" })}` : near ? relativeDay(startDay, today) : dayText(startDay, { ...SHORT, ...(Math.abs(daysBetween(today, startDay)) < 300 ? {} : { year: "numeric" }) });
  const timeLabel = draft.allDay ? "All day" : reminding ? timeText(draft.start) : spanText(draft.start, draft.end);
  const repeat = choiceOf(draft.rrule, startDay);
  const repeatLabel = !draft.rrule ? "Repeat" : repeatChoices(startDay).find((c) => c.value === repeat)?.label ?? draft.original?.repeatText ?? "Custom repeat";
  const guestLabel = draft.guests.length === 0 ? "Guests" : draft.guests.length === 1 ? draft.guests[0]!.name || draft.guests[0]!.address : `${draft.guests.length} guests`;

  const invites = draft.guests.length > 0 && Boolean(calendar?.canInvite);
  const noInvites = !reminding && draft.guests.length > 0 && !calendar?.canInvite;
  const inviter = noInvites && !editing ? events.find((c) => c.canInvite) : undefined;
  const mustEmail = calendar?.provider === "caldav";
  const title = (reads ? seen!.typed.title : text).trim();
  const ready = title !== "" && !saving && (reminding || (!noInvites && draft.calendarId !== ""));
  const save = async () => {
    if (!ready) { line.current?.focus(); return; }
    if (reminding) return onRemind({ calendarId: list.id, title, due: dated ? (draft.allDay ? at(startDay) : draft.start) : null, dueHasTime: dated && !draft.allDay }, { ...draft, title, listId: list.id, chosen: dated });
    setSaving(true);
    await onSave({ ...draft, title }, invites && (draft.invite || mustEmail));
    setSaving(false);
  };
  const key = (e: KeyboardEvent) => {
    // Pickers float outside the card and close themselves.
    if (e.defaultPrevented || !card.current?.contains(e.target as Node)) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
    if (e.key === "Enter" && !e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey || e.target === line.current)) { e.preventDefault(); void save(); }
  };
  useEffect(() => { const el = line.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); }, []);
  const toggle = (f: Field) => () => setField((was) => (was === f ? null : f));

  return (
    <FloatingPortal>
      <FloatingOverlay ref={leaveRef("veil")} className={clsx(styles.veil, floating && styles.floating)} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <FloatingFocusManager context={context} initialFocus={line} returnFocus>
          <section ref={(el) => { card.current = el; refs.setFloating(el); }} role="dialog" aria-modal="true" aria-label={editing ? "Edit event" : reminding ? "New reminder" : "New event"} data-panel="" className={styles.card} style={colorVar(reminding ? list.color : calendar?.color)} onKeyDown={key}>
            <header className={styles.head}>
              {editing || !lists.length ? <h2>{editing ? "Edit event" : "New event"}</h2> : (
                <SegmentedControl<Kind> label="What to add" value={kind} onChange={(k) => { setKind(k); setField(null); type(text, k === "reminder"); line.current?.focus(); }} options={[{ value: "event", label: "Event", icon: <CalendarDays size={13} strokeWidth={1.75} /> }, { value: "reminder", label: "Reminder", icon: <ListTodo size={13} strokeWidth={1.75} /> }]} />
              )}
              <IconButton label="Close" shortcut="Escape" onClick={onClose}><X size={15} strokeWidth={1.5} /></IconButton>
            </header>
            <div className={styles.typed}>
              <textarea ref={line} rows={1} spellCheck={false} className={styles.line} value={text} aria-label="Title" placeholder={editing ? "Title" : reminding ? "Call the bank tomorrow 9am" : floating ? "Coffee with Alex 3pm at Blue Bottle" : "Coffee with Alex tomorrow 3pm at Blue Bottle"} onChange={(e) => type(e.target.value.replace(/\n/g, " "))} />
              <Reveal open={reads && title !== "" && title.toLowerCase() !== text.trim().toLowerCase()}><p className={styles.saved}>{title || "\u00a0"}</p></Reveal>
            </div>
            <div className={styles.chips}>
              <Popover label="Date" className={styles.pop} trigger={chip({ icon: <CalendarDays {...I} />, about: "Date", label: reminding && !dated ? "Date" : dateLabel, set: dated })}>
                {(close) => <DatePick day={startDay} last={endDay} first={first} allDay={draft.allDay} single={reminding} onDay={(d) => { setDay(d); close(); }} onLast={setLastDay} onAllDay={setAllDay} />}
              </Popover>
              <Popover label="Time" className={styles.pop} trigger={chip({ icon: <Clock {...I} />, about: "Time", label: reminding && !dated ? "Time" : timeLabel, set: dated })}>
                {(close) => <TimePick start={draft.allDay ? null : minutesOf(draft.start)} length={length} single={reminding} onAllDay={() => { setAllDay(true); close(); }} onPick={(m, l, done) => { setTime(m, l); if (done) close(); }} />}
              </Popover>
              {reminding ? null : (
                <>
                  {chip({ icon: <MapPin {...I} />, about: "Place", label: draft.location || "Place", set: Boolean(draft.location), on: field === "place", onClick: toggle("place") })}
                  {chip({ icon: <UserPlus {...I} />, about: "Guests", label: guestLabel, set: draft.guests.length > 0, on: field === "guests", onClick: toggle("guests") })}
                  {calendar?.canMeet ? chip({ icon: <Video {...I} />, about: "Google Meet", label: "Google Meet", set: draft.meet, onClick: () => set({ meet: !draft.meet }) }) : null}
                  <Popover label="Repeat" className={styles.pop} trigger={chip({ icon: <Repeat {...I} />, about: "Repeat", label: repeatLabel, set: Boolean(draft.rrule) })}>
                    {(close) => <RepeatPick rule={draft.rrule} day={startDay} allDay={draft.allDay} custom={draft.original?.repeatText ?? null} onChange={(rrule, done) => { set({ rrule }); if (done) close(); }} />}
                  </Popover>
                  <Popover label="Alert" className={styles.pop} trigger={chip({ icon: <Bell {...I} />, about: "Alert", label: draft.alerts === null ? "Alert" : draft.alerts.length > 2 ? `${draft.alerts.length} alerts` : alertsText(draft.alerts), set: draft.alerts !== null })}>
                    <AlertPick value={draft.alerts} usual={draft.allDay ? [] : usualAlerts} onChange={(next) => set({ alerts: next })} />
                  </Popover>
                  {chip({ icon: <TextAlignStart {...I} />, about: "Notes", label: "Notes", set: Boolean(draft.description), on: field === "notes", onClick: toggle("notes") })}
                  {chip({ icon: <Moon {...I} />, about: "Show me as free", label: "Show me as free", set: !draft.busy, onClick: () => set({ busy: !draft.busy }) })}
                  {invites && !editing && !mustEmail ? chip({ icon: <Send {...I} />, about: "Email the guests", label: "Email the guests", set: draft.invite, onClick: () => onChange({ invite: !draft.invite }) }) : null}
                </>
              )}
            </div>
            <Reveal open={field !== null && !reminding}>
              <div key={field} className={styles.field}>
                {field === "place" ? <input autoFocus value={draft.location} placeholder="Address, room or link" aria-label="Place" onChange={(e) => set({ location: e.target.value })} />
                  : field === "guests" ? <RecipientField autoFocus compact label="" placeholder="Name or email" value={draft.guests.map(({ name, address }) => ({ name, address }))} onChange={(next) => set({ guests: next.map((a) => ({ optional: draft.guests.find((g) => g.address === a.address)?.optional ?? false, ...a })) })} />
                  : field === "notes" ? <textarea autoFocus rows={3} value={draft.description} placeholder="Notes" aria-label="Notes" onChange={(e) => set({ description: e.target.value })} /> : null}
              </div>
            </Reveal>
            <Reveal open={noInvites}>
              <p className={styles.wrong} role="alert">{calendar?.provider === "mac" ? "macOS doesn't let apps invite people on this calendar." : "This calendar can't send invitations."} {inviter ? <button type="button" onClick={() => set({ calendarId: inviter.id })}>Use {inviter.name}</button> : null}</p>
            </Reveal>
            <footer className={styles.foot}>
              {editing ? <span className={styles.calendar}><i /><span>{calendar?.name}</span></span> : (
                <Popover label="Calendar" placement="top-start" className={styles.pop} trigger={<button type="button" className={clsx(styles.calendar, styles.pick)} aria-label={`Calendar: ${(reminding ? list : calendar)?.name ?? "none"}`}><i /><span>{(reminding ? list : calendar)?.name}</span><ChevronDown size={13} strokeWidth={1.75} /></button>}>
                  {(close) => <CalendarPick calendars={reminding ? lists : events} value={reminding ? list.id : draft.calendarId} onPick={(c) => { if (reminding) setListId(c.id); else set({ calendarId: c.id, ...(c.canMeet ? {} : { meet: false }) }); close(); }} />}
                </Popover>
              )}
              <Button variant="primary" disabled={!ready} onClick={() => void save()}>{editing ? "Save" : reminding ? "Add reminder" : invites && (draft.invite || mustEmail) ? "Send invitations" : "Add event"}<Kbd combo="mod+Enter" className={styles.kbd} /></Button>
            </footer>
          </section>
        </FloatingFocusManager>
      </FloatingOverlay>
    </FloatingPortal>
  );
}
