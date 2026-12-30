import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, PanelRight, Plus, Search, X } from "lucide-react";
import clsx from "clsx";
import type { CalendarEvent, PendingInvitation } from "@flint/core";
import { flint } from "../../lib/api";
import { useShortcut } from "../../lib/useShortcut";
import { readStored, writeStored } from "../../lib/storage";
import { SPRING, canAnimate } from "../../lib/motion";
import { PaneHeader } from "../../shell/PaneHeader";
import { useAppCore } from "../../state/AppContext";
import { navStore } from "../../state/nav";
import { Button, EmptyState, IconButton, SegmentedControl, Skeleton } from "../../ui";
import { useNow } from "../home/useNow";
import { Agenda } from "./Agenda";
import { AskDialog } from "./AskDialog";
import { calendarStore, closeRail, draftOf, editDraft, ensureDays, goDay, newDraft, openEvent, patchOf, setCalendar, setMode, startCalendar, startDraft, useCalendar, type CalendarMode, type EventDraft, type NewEvent } from "./calendarStore";
import { Composer } from "./Composer";
import { useMacCalendars } from "../settings/calendars/useMacCalendars";
import { CalendarList } from "./CalendarList";
import { addDays, addMonths, at, dayOf, daysOf, dayText, firstWeekday, range, timeText, weekOf, weeksOf } from "./dates";
import { EventDetails } from "./EventDetails";
import { colorsOf } from "./look";
import { MiniMonth } from "./MiniMonth";
import { MonthGrid } from "./MonthGrid";
import { Pending } from "./Pending";
import { TimeGrid } from "./TimeGrid";
import { useCalendarActions } from "./useCalendarActions";
import styles from "./CalendarView.module.css";

const MODES: { value: CalendarMode; label: string }[] = [{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }, { value: "agenda", label: "List" }];
const AGENDA_DAYS = 30;
const NARROW = 860;
const RAIL_KEY = "flint.calendarRail";
const I = { size: 16, strokeWidth: 1.5 } as const;

function daysFor(mode: CalendarMode, day: string, first: number): string[] {
  if (mode === "day") return [day];
  if (mode === "week") return range(weekOf(day, first), 7);
  if (mode === "agenda") return range(day, AGENDA_DAYS);
  const weeks = weeksOf(day, first);
  return range(weeks[0]!, weeks.length * 7);
}
function titleFor(mode: CalendarMode, days: string[], day: string): string {
  if (mode === "day") return dayText(day, { weekday: "long", month: "long", day: "numeric" });
  if (mode === "month") return dayText(day, { month: "long", year: "numeric" });
  const [a, b] = [days[0]!, days.at(-1)!];
  if (a.slice(0, 7) === b.slice(0, 7)) return dayText(a, { month: "long", year: "numeric" });
  return `${dayText(a, a.slice(0, 4) === b.slice(0, 4) ? { month: "short" } : { month: "short", year: "numeric" })} – ${dayText(b, { month: "short", year: "numeric" })}`;
}
export const zoneClock = (zone: string) => ({
  label: zone.split("/").at(-1)!.replaceAll("_", " "),
  hourOf: (ms: number) => new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZone: zone }).format(ms),
});

function SearchBox({ onClose, onPick }: { onClose: () => void; onPick: (e: CalendarEvent) => void }) {
  const [text, setText] = useState("");
  const [hits, setHits] = useState<CalendarEvent[] | null>(null);
  const [active, setActive] = useState(0);
  const calendars = useCalendar((c) => c.calendars);
  const colors = useMemo(() => colorsOf(calendars), [calendars]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!text.trim()) { setHits(null); return; }
    let live = true;
    const t = setTimeout(() => void flint.searchEvents(text.trim()).then((list) => { if (live) { setHits(list); setActive(0); } }, () => live && setHits([])), 120);
    return () => { live = false; clearTimeout(t); };
  }, [text]);
  return (
    <div ref={box} className={clsx(styles.search, "no-drag")} onBlur={(e) => { if (!box.current?.contains(e.relatedTarget)) onClose(); }}>
      <Search size={14} strokeWidth={1.5} />
      <input
        autoFocus value={text} placeholder="Search events" aria-label="Search events" role="combobox" aria-expanded={Boolean(hits)} aria-controls="event-hits" onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
          else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const n = hits?.length ?? 0; if (n) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n); }
          else if (e.key === "Enter" && hits?.[active]) onPick(hits[active]!);
        }}
      />
      <IconButton label="Close search" onClick={onClose}><X size={14} strokeWidth={1.5} /></IconButton>
      {hits ? (
        <div className={styles.hits} id="event-hits" role="listbox" aria-label="Events found">
          {hits.length === 0 ? <p>No events with “{text.trim()}”.</p> : hits.map((e, i) => (
            <button key={e.id} type="button" role="option" aria-selected={i === active} onMouseMove={() => setActive(i)} onMouseDown={(x) => x.preventDefault()} onClick={() => onPick(e)}>
              <i style={{ background: colors.get(e.calendarId) }} /><span>{e.title}</span><small>{dayText(daysOf(e)[0], { month: "short", day: "numeric", year: "numeric" })}{e.allDay ? "" : `, ${timeText(e.start)}`}</small>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function CalendarView() {
  const { settings } = useAppCore();
  const prefs = settings.calendar;
  const mac = useMacCalendars();
  const { mode, day, calendars, events, reminders, problems, pending, ready, loaded, openId, draft } = useCalendar((c) => c);
  const actions = useCalendarActions();
  const now = useNow();
  const today = dayOf(now);
  const first = firstWeekday(prefs.weekStart);
  const days = useMemo(() => daysFor(mode, day, first), [mode, day, first]);
  const colors = useMemo(() => colorsOf(calendars), [calendars]);
  const shown = useMemo(() => events.filter((e) => prefs.showDeclined || e.yourResponse !== "declined" || e.id === openId), [events, prefs.showDeclined, openId]);
  const open = events.find((e) => e.id === openId);
  const [searching, setSearching] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [railOn, setRailOn] = useState(() => readStored(RAIL_KEY) !== "0");
  const pane = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const busyRail = Boolean(open);
  const rail = busyRail || (railOn && !narrow);

  useEffect(() => startCalendar(), []);
  useEffect(() => ensureDays(days[0]!, days.at(-1)!), [days]);
  useEffect(() => {
    const el = pane.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setNarrow(el.clientWidth < NARROW));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // Moving in time slides the page the way time runs; changing the view fades it.
  const slide = useCallback((by: number) => {
    if (canAnimate()) main.current?.animate([{ opacity: 0, translate: `${by * 28}px 0` }, { opacity: 1, translate: "0 0" }], { duration: 320, easing: SPRING });
  }, []);
  const to = (next: string, nextMode?: CalendarMode) => {
    if (next !== day) slide(next > day ? 1 : -1);
    goDay(next, nextMode);
  };
  const step = (by: number) => to(mode === "month" ? addMonths(day, by) : addDays(day, by * (mode === "day" ? 1 : 7)));
  const create = (from: NewEvent) => startDraft(newDraft(from, prefs));
  const createNow = () => create(day === today ? {} : { start: at(day, 540) });
  const edit = (e: CalendarEvent) => { if (e.editable) startDraft(draftOf(e)); };
  const close = () => closeRail();
  const shift = (e: CalendarEvent, by: number) => actions.tryChange(e, e.allDay
    ? { allDay: true, startDate: addDays(e.startDate!, by), endDate: addDays(e.endDate!, by), start: e.start, end: e.end }
    : { start: at(addDays(dayOf(e.start), by), new Date(e.start).getHours() * 60 + new Date(e.start).getMinutes()), end: at(addDays(dayOf(e.end), by), new Date(e.end).getHours() * 60 + new Date(e.end).getMinutes()) });
  const save = async (d: EventDraft, notify: boolean): Promise<boolean> => {
    if (!d.original) {
      closeRail();
      const ok = await actions.create(d, notify);
      // What was typed comes back when it could not be saved.
      if (!ok && !calendarStore.getState().draft) startDraft(d);
      return ok;
    }
    const patch = patchOf(d);
    closeRail();
    if (Object.keys(patch).length) actions.tryChange(d.original, patch);
    return true;
  };
  const showPending = (p: PendingInvitation) => {
    if (p.eventId) { to(p.startDate ?? dayOf(p.start)); openEvent(p.eventId); } else if (p.threadId !== null) navStore.getState().openThread(p.threadId, { fromOutside: true });
  };
  const relatedMail = (e: CalendarEvent) => { navStore.getState().go({ view: "inbox" }); navStore.getState().openSearch(); navStore.getState().setSearch(`"${e.title}"`); };

  const free = () => calendarStore.getState().draft === null && navStore.getState().overlay === null && !navStore.getState().settingsOpen && document.querySelector('[role="menu"]') === null;
  useShortcut("t", () => to(today), { when: free });
  useShortcut("d", () => setMode("day"), { when: free });
  useShortcut("w", () => setMode("week"), { when: free });
  useShortcut("m", () => setMode("month"), { when: free });
  useShortcut("l", () => setMode("agenda"), { when: free });
  useShortcut("n", createNow, { when: free });
  useShortcut(["ArrowLeft", "k"], () => step(-1), { when: free });
  useShortcut(["ArrowRight", "j"], () => step(1), { when: free });
  useShortcut(["/", "mod+f"], () => setSearching(true), { when: free });
  useShortcut("e", () => { if (open) edit(open); }, { when: () => free() && Boolean(open?.editable) });
  useShortcut(["Backspace", "Delete"], () => { if (open) actions.tryRemove(open); }, { when: () => free() && Boolean(open) });
  useShortcut("Escape", () => { if (!busyRail) return false; close(); return undefined; }, { allowInInput: true, when: () => document.querySelector('[role="dialog"], [role="listbox"]') === null });

  const ghost = draft && !draft.original && !draft.allDay && draft.end > draft.start ? { start: draft.start, end: draft.end, title: draft.title, color: colors.get(draft.calendarId) } : null;
  const covered = loaded && loaded.from <= at(days[0]!) && loaded.to >= at(addDays(days.at(-1)!, 1));
  const none = ready && calendars.length === 0;

  return (
    <div ref={pane} className={styles.pane}>
      <PaneHeader title={none ? "Calendar" : titleFor(mode, days, day)} className={styles.header}>
        {none ? null : searching ? (
          <SearchBox onClose={() => setSearching(false)} onPick={(e) => { setSearching(false); to(daysOf(e)[0]); openEvent(e.id); }} />
        ) : (
          <>
            <Button size="sm" variant="ghost" onClick={() => to(today)}>Today</Button>
            <IconButton label={mode === "day" ? "Previous day" : mode === "month" ? "Previous month" : "Previous week"} shortcut="ArrowLeft" onClick={() => step(-1)}><ChevronLeft {...I} /></IconButton>
            <IconButton label={mode === "day" ? "Next day" : mode === "month" ? "Next month" : "Next week"} shortcut="ArrowRight" onClick={() => step(1)}><ChevronRight {...I} /></IconButton>
            <SegmentedControl label="View" options={MODES} value={mode} onChange={setMode} />
            <IconButton label="Search events" shortcut="/" onClick={() => setSearching(true)}><Search {...I} /></IconButton>
            {narrow ? null : <IconButton label={railOn ? "Hide side panel" : "Show side panel"} onClick={() => { writeStored(RAIL_KEY, railOn ? "0" : "1"); setRailOn(!railOn); }}><PanelRight {...I} /></IconButton>}
            <Button size="sm" variant="primary" icon={<Plus size={14} strokeWidth={2} />} onClick={createNow}>New event</Button>
          </>
        )}
      </PaneHeader>
      {none ? (
        <EmptyState title="No calendars yet." description="Add a Google, iCloud or Fastmail calendar, or show the ones already on this Mac." action={<Button variant="primary" onClick={() => navStore.getState().openSettings("calendars")}>Add a calendar</Button>} />
      ) : (
        <div className={styles.body}>
          <div ref={main} className={styles.main} key={mode}>
            {!ready ? <div className={styles.loading}><Skeleton height={16} width={180} /><Skeleton height={240} /></div>
              : mode === "month" ? <MonthGrid day={day} first={first} events={shown} colors={colors} openId={openId} weekNumbers={prefs.weekNumbers} onOpen={(e) => openEvent(e.id)} onEdit={edit} onCreate={(d) => create({ start: at(d, 540) })} onMoveDay={shift} onDay={(d) => goDay(d, "day")} />
              : mode === "agenda" ? (
                <div className={styles.list}><Agenda days={days} now={now} events={shown} reminders={reminders} colors={colors} openId={openId} hideEmpty={prefs.hideEmptyDays} onOpen={(e) => openEvent(e.id)} onCheck={(r, done) => void actions.check(r, done)} empty={covered ? <EmptyState title="Nothing planned." description="The next 30 days are clear." /> : <Skeleton height={200} />} /></div>
              ) : (
                <TimeGrid
                  days={days} events={shown} reminders={reminders} colors={colors} openId={openId} ghost={ghost} zone={prefs.zones[0] ? zoneClock(prefs.zones[0]) : null}
                  onOpen={(e) => openEvent(e.id)} onEdit={edit} onDay={(d) => goDay(d, "day")} onCheck={(r, done) => void actions.check(r, done)}
                  onCreate={(w) => create("start" in w ? w : { allDay: true, ...w })} onMove={(e, start, end) => actions.tryChange(e, { start, end })}
                />
              )}
          </div>
          {rail ? (
            <aside className={clsx(styles.rail, narrow && styles.over)} aria-label={open ? "Event" : "Calendars"}>
              {open ? <EventDetails key={open.id} event={open} calendar={calendars.find((c) => c.id === open.calendarId)} now={now} onClose={close} onEdit={() => edit(open)} onDelete={() => actions.tryRemove(open)} onAnswer={(r) => void actions.answer(open, r)} onAlerts={(m) => void actions.alerts(open, m)} usualAlerts={prefs.alertMinutes} onMail={() => relatedMail(open)} />
                : (
                  <div className={styles.side}>
                    <MiniMonth day={day} today={today} first={first} events={shown} colors={colors} days={mode === "month" ? undefined : days} markers={prefs.markers} weekNumbers={prefs.weekNumbers} onPick={(d) => to(d)} onDouble={(d) => goDay(d, "day")} />
                    <Pending list={pending} onAnswer={(p, r) => void actions.answerPending(p, r)} onOpen={showPending} />
                    {problems.map((p) => <p key={p.sourceId} className={styles.problem}>{p.name}: {p.message} {p.signIn ? <button type="button" onClick={() => navStore.getState().openSettings("calendars")}>Sign in again</button> : null}</p>)}
                    <CalendarList calendars={calendars} onChange={(id, patch) => void setCalendar(id, patch)} />
                    {mac.available && !mac.blocked && !prefs.macCalendars ? <button type="button" className={styles.addMac} onClick={() => void mac.turnOn()}><Plus size={14} strokeWidth={1.5} />Show this Mac's calendars</button> : null}
                    {reminders.some((r) => r.due === null && !r.done) ? <section><h3 className={styles.sideHead}>To do, no date</h3>{reminders.filter((r) => r.due === null && !r.done).map((r) => <label key={r.id} className={styles.todo}><input type="checkbox" checked={false} onChange={() => void actions.check(r, true)} style={{ borderColor: colors.get(r.calendarId) }} />{r.title}</label>)}</section> : null}
                  </div>
                )}
            </aside>
          ) : null}
        </div>
      )}
      {draft ? <Composer usualAlerts={prefs.alertMinutes} key={draft.id ?? "new"} draft={draft} calendars={calendars} first={first} onChange={editDraft} onSave={save} onRemind={(r, d) => void actions.remind(r, d)} onClose={close} /> : null}
      <AskDialog actions={actions} />
    </div>
  );
}
