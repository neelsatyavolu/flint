import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronsDownUp, ChevronsUpDown, Copy, ExternalLink, Pencil, Plus, Search, Settings2, Trash2, Video, X } from "lucide-react";
import type { CalendarEvent, CalendarReminder, PendingInvitation } from "@flint/core";
import { DEFAULT_CALENDAR_SETTINGS } from "@flint/core/calendar/types";
import { parseQuickEvent } from "@flint/core/calendar/quickAdd";
import { flint } from "../../../lib/api";
import { getHost, openExternal } from "../../../lib/host";
import { useSettings } from "../../../lib/hooks";
import { readStored, writeStored } from "../../../lib/storage";
import { AnchoredMenu, Button, IconButton, SegmentedControl, useToast, type MenuItem } from "../../../ui";
import { greeting } from "../../home/greeting";
import { useNow } from "../../home/useNow";
import { Agenda } from "../Agenda";
import { AskDialog } from "../AskDialog";
import { calendarStore, closeRail, draftOf, editDraft, ensureDays, goDay, newDraft, openEvent, patchOf, reloadCalendar, startCalendar, startDraft, useCalendar, type EventDraft } from "../calendarStore";
import { addDays, addMonths, at, dayOf, dayText, firstWeekday, minutesOf, range, whenText } from "../dates";
import { EventDetails } from "../EventDetails";
import { EventEditor } from "../EventEditor";
import { colorsOf, meetingId } from "../look";
import { MiniMonth } from "../MiniMonth";
import { Pending } from "../Pending";
import { useCalendarActions } from "../useCalendarActions";
import { summary } from "./summary";
import { WorldClocks } from "./WorldClocks";
import styles from "./Panel.module.css";

const I = { size: 15, strokeWidth: 1.5 } as const;
const AHEAD = 21;
const FOLD_KEY = "flint.panelFolded";
const host = () => getHost()?.panel;
const inFlint = (action: string, arg?: string) => void host()?.open(action, arg);
type Show = "all" | "events" | "reminders";

/** The menu bar calendar: the month, invitations to answer, and what is coming up. Everything can be done without opening Flint. */
export function Panel() {
  const { settings } = useSettings();
  const prefs = settings?.calendar ?? DEFAULT_CALENDAR_SETTINGS;
  const { day, calendars, events, reminders, pending, ready, openId, draft } = useCalendar((c) => c);
  const actions = useCalendarActions();
  const toast = useToast();
  const now = useNow();
  const today = dayOf(now);
  const first = firstWeekday(prefs.weekStart);
  const colors = useMemo(() => colorsOf(calendars), [calendars]);
  const [folded, setFolded] = useState(() => readStored(FOLD_KEY) === "1");
  const [show, setShow] = useState<Show>("all");
  const [query, setQuery] = useState<string | null>(null);
  const [hits, setHits] = useState<CalendarEvent[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; event: CalendarEvent } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const days = useMemo(() => range(day, AHEAD), [day]);
  const open = events.find((e) => e.id === openId);
  const shown = useMemo(() => events.filter((e) => prefs.showDeclined || e.yourResponse !== "declined"), [events, prefs.showDeclined]);
  const jump = useMemo(() => {
    if (!query?.trim()) return null;
    const q = parseQuickEvent(query, { today, nowMinutes: minutesOf(now), defaultMinutes: 30 });
    return q.dated && !q.title.trim() ? q.date : null;
  }, [query, today, now]);

  useEffect(() => startCalendar(), []);
  useEffect(() => { ensureDays(addMonths(day, -1), addDays(day, AHEAD + 31)); }, [day]);
  // Each opening starts from today, and asks for what changed while the panel was away.
  useEffect(() => host()?.onShown(() => {
    if (!calendarStore.getState().draft) { goDay(dayOf(Date.now())); closeRail(); setQuery(null); }
    void reloadCalendar();
  }), []);
  useEffect(() => {
    if (!query?.trim()) { setHits([]); return; }
    let live = true;
    const t = setTimeout(() => void flint.searchEvents(query.trim()).then((l) => live && setHits(l), () => undefined), 120);
    return () => { live = false; clearTimeout(t); };
  }, [query]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector('[role="menu"], [role="dialog"]')) return;
      e.preventDefault();
      if (calendarStore.getState().draft || calendarStore.getState().openId) closeRail();
      else if (query !== null) setQuery(null);
      else void host()?.hide();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [query]);

  const pick = (d: string) => { goDay(d); scroll.current?.scrollTo({ top: 0 }); };
  const create = () => startDraft(newDraft(day === today ? {} : { start: at(day, 540) }, prefs));
  const save = async (d: EventDraft, notify: boolean): Promise<boolean> => {
    closeRail();
    if (d.original) { const patch = patchOf(d); if (Object.keys(patch).length) actions.tryChange(d.original, patch); return true; }
    const ok = await actions.create(d, notify);
    if (!ok && !calendarStore.getState().draft) startDraft(d);
    return ok;
  };
  const seeInFlint = (e: CalendarEvent) => inFlint("calendar", JSON.stringify({ at: e.allDay ? at(e.startDate!) : e.start, id: e.id }));
  const showPending = (p: PendingInvitation) => { if (p.eventId) { goDay(p.startDate ?? dayOf(p.start)); openEvent(p.eventId); } else inFlint("calendar", JSON.stringify({ at: p.start })); };
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => toast.show({ message: `${what} copied`, timeout: 2000 }));
  const menuFor = (e: CalendarEvent): MenuItem[] => {
    const id = meetingId(e);
    const url = e.conference?.url;
    return [
      ...(url ? [{ id: "join", label: `Join ${e.conference!.label}`, icon: <Video {...I} />, onSelect: () => openExternal(url) }, { id: "link", label: "Copy link", icon: <Copy {...I} />, onSelect: () => copy(url, "Link") }] : []),
      ...(id ? [{ id: "id", label: "Copy meeting ID", onSelect: () => copy(id, "Meeting ID") }] : []),
      { id: "copy", label: "Copy details", onSelect: () => copy([e.title, whenText(e, today), e.location, url].filter(Boolean).join("\n"), "Details") },
      ...(e.yourResponse ? [{ type: "separator" as const, id: "s1" }, ...(["accepted", "tentative", "declined"] as const).map((r) => ({ id: r, label: { accepted: "Yes", tentative: "Maybe", declined: "No" }[r], checked: e.yourResponse === r, onSelect: () => void actions.answer(e, r) }))] : []),
      { type: "separator", id: "s2" },
      ...(e.editable ? [{ id: "edit", label: "Edit", icon: <Pencil {...I} />, onSelect: () => startDraft(draftOf(e)) }] : []),
      { id: "open", label: "Open in Flint", icon: <ExternalLink {...I} />, onSelect: () => seeInFlint(e) },
      ...(calendars.find((c) => c.id === e.calendarId)?.writable ? [{ id: "delete", label: e.editable ? "Delete" : "Remove from my calendar", icon: <Trash2 {...I} />, danger: true, onSelect: () => actions.tryRemove(e) }] : []),
    ];
  };

  if (ready && calendars.length === 0) return (
    <div className={styles.empty}><CalendarDays size={22} strokeWidth={1.5} /><p>No calendars yet.</p><Button variant="primary" onClick={() => inFlint("settings", "calendars")}>Add a calendar</Button></div>
  );
  if (draft) return <div className={styles.page}><EventEditor key={draft.id ?? "new"} draft={draft} calendars={calendars} defaultMinutes={prefs.defaultMinutes} onChange={editDraft} onSave={save} onClose={closeRail} /></div>;
  const hasReminders = calendars.some((c) => c.kind === "reminders" && c.visible);
  return (
    <div className={styles.panel}>
      {open ? (
        <div className={styles.page}>
          <EventDetails event={open} calendar={calendars.find((c) => c.id === open.calendarId)} now={now} onClose={closeRail} onEdit={() => startDraft(draftOf(open))} onDelete={() => actions.tryRemove(open)} onAnswer={(r) => void actions.answer(open, r)} />
          <button type="button" className={styles.inFlint} onClick={() => seeInFlint(open)}>Open in Flint</button>
        </div>
      ) : (
        <>
          <header className={styles.head}>
            {query === null ? (
              <>
                <div className={styles.hello}><h1>{greeting(now, "")}</h1><p>{ready ? summary(events, now) : "\u00a0"}</p></div>
                <IconButton label="Search or go to a date" onClick={() => setQuery("")}><Search {...I} /></IconButton>
                <IconButton label="Calendar settings" onClick={() => inFlint("settings", "calendars")}><Settings2 {...I} /></IconButton>
                <IconButton label="New event" onClick={create}><Plus {...I} /></IconButton>
              </>
            ) : (
              <div className={styles.search}>
                <Search size={14} strokeWidth={1.5} />
                <input autoFocus value={query} placeholder="Find an event, or a date like Mar 5" aria-label="Find an event or go to a date" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && jump) { pick(jump); setQuery(null); } else if (e.key === "Enter" && hits[0]) { openEvent(hits[0].id); goDay(dayOf(hits[0].start)); } }} />
                <IconButton label="Close search" onClick={() => setQuery(null)}><X size={14} strokeWidth={1.5} /></IconButton>
              </div>
            )}
          </header>
          {query?.trim() ? (
            <div className={styles.scroll}>
              {jump ? <button type="button" className={styles.jump} onClick={() => { pick(jump); setQuery(null); }}>Go to {dayText(jump, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</button> : null}
              <Agenda compact days={[...new Set(hits.map((e) => (e.allDay ? e.startDate! : dayOf(e.start))))].sort()} now={now} events={hits} reminders={[]} colors={colors} hideEmpty onOpen={(e) => { openEvent(e.id); goDay(e.allDay ? e.startDate! : dayOf(e.start)); }} onCheck={() => undefined} empty={jump ? null : <p className={styles.none}>No events with “{query.trim()}”.</p>} />
            </div>
          ) : (
            <>
              <div className={styles.month}>
                <MiniMonth day={day} today={today} first={first} events={shown} colors={colors} folded={folded} markers={prefs.markers} weekNumbers={prefs.weekNumbers} onPick={pick} onDouble={(d) => startDraft(newDraft({ start: at(d, 540) }, prefs))} />
                <button type="button" className={styles.fold} aria-label={folded ? "Show the month" : "Show only the week"} onClick={() => { writeStored(FOLD_KEY, folded ? "0" : "1"); setFolded(!folded); }}>{folded ? <ChevronsUpDown size={13} strokeWidth={1.5} /> : <ChevronsDownUp size={13} strokeWidth={1.5} />}</button>
              </div>
              <div ref={scroll} className={styles.scroll}>
                <Pending compact list={pending} onAnswer={(p, r) => void actions.answerPending(p, r)} onOpen={showPending} />
                {hasReminders ? <SegmentedControl label="Show" className={styles.filter} value={show} onChange={setShow} options={[{ value: "all", label: "All" }, { value: "events", label: "Events" }, { value: "reminders", label: "Reminders" }]} /> : null}
                <Agenda compact days={days} now={now} events={show === "reminders" ? [] : shown} reminders={show === "events" ? [] : reminders} colors={colors} hideEmpty={prefs.hideEmptyDays} onOpen={(e) => openEvent(e.id)} onMenu={(event, p) => setMenu({ ...p, event })} onCheck={(r: CalendarReminder, done) => void actions.check(r, done)} empty={ready ? <p className={styles.none}>Nothing planned for the next three weeks.</p> : null} />
              </div>
              {prefs.zones.length ? <WorldClocks zones={prefs.zones} now={now} /> : null}
            </>
          )}
        </>
      )}
      {menu ? <AnchoredMenu x={menu.x} y={menu.y} items={menuFor(menu.event)} onClose={() => setMenu(null)} /> : null}
      <AskDialog actions={actions} />
    </div>
  );
}
