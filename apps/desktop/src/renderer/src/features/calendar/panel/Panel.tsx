import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import clsx from "clsx";
import { CalendarDays, CircleDot, Copy, ExternalLink, Pencil, Plus, Search, Settings2, Trash2, Video, X } from "lucide-react";
import type { Account, CalendarEvent, CalendarReminder, PendingInvitation } from "@flint/core";
import { DEFAULT_CALENDAR_SETTINGS, type PanelPart } from "@flint/core/calendar/types";
import { parseQuickEvent } from "@flint/core/calendar/quickAdd";
import { flint } from "../../../lib/api";
import { getHost, openExternal } from "../../../lib/host";
import { useSettings } from "../../../lib/hooks";
import { readStored, writeStored } from "../../../lib/storage";
import { cascade, canAnimate, EASE_OUT, finishMotion } from "../../../lib/motion";
import { AnchoredMenu, Avatar, Button, IconButton, useToast, type MenuItem } from "../../../ui";
import { greeting } from "../../home/greeting";
import { useNow } from "../../home/useNow";
import { Agenda } from "../Agenda";
import { AskDialog } from "../AskDialog";
import { calendarStore, closeRail, draftOf, ensureDays, goDay, newDraft, openEvent, patchOf, reloadCalendar, startCalendar, startDraft, useCalendar, type EventDraft } from "../calendarStore";
import { addDays, addMonths, at, dayOf, dayText, firstWeekday, minutesOf, range, whenText } from "../dates";
import { colorsOf, meetingId } from "../look";
import { MiniMonth } from "../MiniMonth";
import { Pending } from "../Pending";
import { useCalendarActions } from "../useCalendarActions";
import { PanelSettings } from "./PanelSettings";
import { summary } from "./summary";
import { WorldClocks } from "./WorldClocks";
import styles from "./Panel.module.css";

const I = { size: 15, strokeWidth: 1.5 } as const;
const NO_EVENTS: CalendarEvent[] = [];
const FOLD_KEY = "flint.panelFolded";
const host = () => getHost()?.panel;
const inFlint = (action: string, arg?: string) => void host()?.open(action, arg);
type Show = "all" | "events" | "reminders";
const SHOWS: { value: Show; label: string }[] = [{ value: "all", label: "All" }, { value: "events", label: "Events" }, { value: "reminders", label: "Reminders" }];

/** The menu bar calendar: the month, invitations to answer, and what is coming up. Everything can be done without opening Penfold. */
export function Panel() {
  const { settings, update } = useSettings();
  const prefs = settings?.calendar ?? DEFAULT_CALENDAR_SETTINGS;
  const { day, calendars, events, reminders, pending, ready, openId, draft } = useCalendar((c) => c);
  const actions = useCalendarActions();
  const toast = useToast();
  const now = useNow();
  const today = dayOf(now);
  const first = firstWeekday(prefs.weekStart);
  const colors = useMemo(() => colorsOf(calendars), [calendars]);
  const [folded, setFolded] = useState(() => readStored(FOLD_KEY) === "1");
  const [picked, setShow] = useState<Show>("all");
  const [setting, setSetting] = useState(false);
  /** Back from the settings, which is the one time the calendar slides in. */
  const [returned, setReturned] = useState(false);
  const [me, setMe] = useState<Account | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [hits, setHits] = useState<CalendarEvent[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; event: CalendarEvent } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  /** The row last pressed: an event over several days has more than one. */
  const pressed = useRef<HTMLElement | null>(null);
  const days = useMemo(() => range(day, prefs.panelDays), [day, prefs.panelDays]);
  const has = (part: PanelPart) => prefs.panelParts.includes(part);
  // Without the buttons there is no way back, so everything shows.
  const filters = has("filters") && calendars.some((c) => c.kind === "reminders" && c.visible);
  const show = filters ? picked : "all";
  const open = events.find((e) => e.id === openId);
  const shown = useMemo(() => events.filter((e) => prefs.showDeclined || e.yourResponse !== "declined"), [events, prefs.showDeclined]);
  const jump = useMemo(() => {
    if (!query?.trim()) return null;
    const q = parseQuickEvent(query, { today, nowMinutes: minutesOf(now), defaultMinutes: 30 });
    return q.dated && !q.title.trim() ? q.date : null;
  }, [query, today, now]);

  useEffect(() => startCalendar(), []);
  useEffect(() => { void flint.listAccounts().then((all) => setMe(all.find((a) => a.enabled) ?? null), () => undefined); }, []);
  useEffect(() => { ensureDays(addMonths(day, -1), addDays(day, prefs.panelDays + 31)); }, [day, prefs.panelDays]);
  // Another day's list fades in where it stands: rows that move sideways are hard to read.
  const list = useRef<HTMLDivElement>(null);
  const was = useRef({ day, show });
  const fade = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const filtered = show !== was.current.show;
    const moved = day !== was.current.day;
    was.current = { day, show };
    if (!list.current || !canAnimate() || (!moved && !filtered)) return;
    if (filtered) return cascade([...list.current.querySelectorAll("[data-agenda-day]")].slice(0, 8), { y: 8, step: 22 });
    fade.current?.cancel();
    fade.current = list.current.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 200, easing: EASE_OUT });
  }, [day, show]);
  // Each opening starts from today, already in place: it goes back while the panel is away, and nothing moves once it shows.
  const reset = useRef(() => {
    if (calendarStore.getState().draft) return;
    flushSync(() => { goDay(dayOf(Date.now())); closeRail(); setQuery(null); setSetting(false); setReturned(false); });
    scroll.current?.scrollTo({ top: 0 });
    finishMotion();
  });
  useEffect(() => host()?.onShown(() => { reset.current(); void reloadCalendar(); }), []);
  const save = async (d: EventDraft, notify: boolean): Promise<boolean> => {
    closeRail();
    if (d.original) { const patch = patchOf(d); if (Object.keys(patch).length) actions.tryChange(d.original, patch); return true; }
    const ok = await actions.create(d, notify);
    if (!ok && !calendarStore.getState().draft) startDraft(d);
    return ok;
  };
  // The details open in a card of their own beside the panel, level with the row.
  const start = open?.start;
  useLayoutEffect(() => {
    if (draft) { void host()?.card({ kind: "compose", draft }); return; }
    if (!openId || start === undefined) { void host()?.card(null); return; }
    const row = pressed.current?.isConnected && pressed.current.dataset.event === openId ? pressed.current : document.querySelector<HTMLElement>(`[data-event="${CSS.escape(openId)}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
    const box = row?.getBoundingClientRect();
    void host()?.card({ kind: "event", id: openId, start, y: box?.height ? box.top + box.height / 2 : window.innerHeight / 3 });
  }, [draft, openId, start]);
  const latest = useRef({ save, actions });
  latest.current = { save, actions };
  useEffect(() => host()?.onAct((action, what) => {
    const { save, actions } = latest.current;
    const event = calendarStore.getState().events.find((e) => e.id === what);
    if (action === "edit" && event) return startDraft(draftOf(event));
    if (action === "save") { const { draft, notify } = JSON.parse(what) as { draft: EventDraft; notify: boolean }; void save(draft, notify); return; }
    if (action === "remind") { const { reminder, draft } = JSON.parse(what) as { reminder: Parameters<typeof actions.remind>[0]; draft: EventDraft }; void actions.remind(reminder, draft); return; }
    closeRail();
    if (action === "hidden") return reset.current();
    if (action === "delete" && event) actions.tryRemove(event);
  }), []);
  /** Anything else pressed in the panel closes the card, and so does scrolling its row away. */
  const press = (t: EventTarget) => { pressed.current = (t as Element).closest<HTMLElement>("[data-event]"); const c = calendarStore.getState(); if (!pressed.current && (c.openId || c.draft)) closeRail(); };
  const toggle = (e: CalendarEvent) => openEvent(calendarStore.getState().openId === e.id ? null : e.id);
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
      else if (setting) { setSetting(false); setReturned(true); }
      else if (query !== null) setQuery(null);
      else void host()?.hide();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [query, setting]);

  const pick = (d: string) => { goDay(d); scroll.current?.scrollTo({ top: 0 }); };
  const create = () => startDraft(newDraft(day === today ? {} : { start: at(day, 540) }, prefs));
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
      { id: "open", label: "Open in Penfold", icon: <ExternalLink {...I} />, onSelect: () => seeInFlint(e) },
      ...(calendars.find((c) => c.id === e.calendarId)?.writable ? [{ id: "delete", label: e.editable ? "Delete" : "Remove from my calendar", icon: <Trash2 {...I} />, danger: true, onSelect: () => actions.tryRemove(e) }] : []),
    ];
  };

  if (ready && calendars.length === 0) return (
    <div className={styles.empty}><CalendarDays size={22} strokeWidth={1.5} /><p>No calendars yet.</p><Button variant="primary" onClick={() => inFlint("settings", "calendars")}>Add a calendar</Button></div>
  );
  const fold = () => { writeStored(FOLD_KEY, folded ? "0" : "1"); setFolded(!folded); };
  const back = day !== today ? <IconButton label="Go to today" onClick={() => pick(today)}><CircleDot {...I} /></IconButton> : null;
  const tools = (
    <>
      <i className={styles.gap} />
      <IconButton label="New event" onClick={create}><Plus {...I} /></IconButton>
      <IconButton label="Search or go to a date" onClick={() => setQuery("")}><Search {...I} /></IconButton>
      <IconButton label="Settings" onClick={() => setSetting(true)}><Settings2 {...I} /></IconButton>
    </>
  );
  return (
    <div className={styles.panel} onPointerDownCapture={(e) => press(e.target)} onWheel={() => { if (openId) closeRail(); }}>
      {setting ? (
        <PanelSettings onBack={() => { setSetting(false); setReturned(true); }} onFlint={() => inFlint("settings", "calendars")} />
      ) : (
        <div className={clsx(styles.main, returned && styles.returned)}>
          {query !== null ? (
            <header className={styles.head}>
              <div className={styles.search}>
                <Search size={14} strokeWidth={1.5} />
                <input autoFocus value={query} placeholder="Find an event, or a date like Mar 5" aria-label="Find an event or go to a date" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && jump) { pick(jump); setQuery(null); } else if (e.key === "Enter" && hits[0]) { openEvent(hits[0].id); goDay(dayOf(hits[0].start)); } }} />
                <IconButton label="Close search" onClick={() => setQuery(null)}><X size={14} strokeWidth={1.5} /></IconButton>
              </div>
            </header>
          ) : null}
          {query?.trim() ? (
            <div className={styles.scroll}>
              {jump ? <button type="button" className={styles.jump} onClick={() => { pick(jump); setQuery(null); }}>Go to {dayText(jump, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</button> : null}
              <Agenda compact days={[...new Set(hits.map((e) => (e.allDay ? e.startDate! : dayOf(e.start))))].sort()} now={now} events={hits} reminders={[]} colors={colors} openId={openId} hideEmpty onOpen={(e) => { toggle(e); goDay(e.allDay ? e.startDate! : dayOf(e.start)); }} onCheck={() => undefined} empty={jump ? null : <p className={styles.none}>No events with “{query.trim()}”.</p>} />
            </div>
          ) : (
            <>
              <div className={clsx(styles.month, query !== null && styles.headless)}>
                <MiniMonth large plain={!has("month")} day={day} today={today} first={first} events={has("dots") ? shown : NO_EVENTS} colors={colors} folded={folded} onFold={fold} markers={prefs.markers} weekNumbers={prefs.weekNumbers} onPick={pick} onDouble={(d) => startDraft(newDraft({ start: at(d, 540) }, prefs))} lead={back} actions={tools} />
              </div>
              <div ref={scroll} className={styles.scroll}>
                {has("greeting") ? (
                  <div className={styles.hello}>
                    <h1>{greeting(now, "")}{me ? <>, <Avatar size={24} address={me.email} name={me.name} accountId={me.id} /> <b>{me.name.trim().split(/\s+/)[0] || me.email.split("@")[0]}</b></> : null}</h1>
                    <p>{ready ? summary(events, now) : "\u00a0"}</p>
                  </div>
                ) : null}
                {has("invitations") ? <Pending compact list={pending} onAnswer={(p, r) => void actions.answerPending(p, r)} onOpen={showPending} /> : null}
                {filters ? <div className={styles.filter} role="group" aria-label="Show">{SHOWS.map((s) => <button key={s.value} type="button" aria-pressed={show === s.value} onClick={() => setShow(s.value)}>{s.label}</button>)}</div> : null}
                <div ref={list}><Agenda compact days={days} now={now} events={show === "reminders" ? NO_EVENTS : shown} reminders={show === "events" ? [] : reminders} colors={colors} openId={openId} noPlaces={!has("places")} hideEmpty={prefs.hideEmptyDays} onHideEmpty={() => void update({ calendar: { hideEmptyDays: true } })} onOpen={toggle} onMenu={(event, p) => setMenu({ ...p, event })} onCheck={(r: CalendarReminder, done) => void actions.check(r, done)} empty={ready ? <p className={styles.none}>Nothing planned for the next {prefs.panelDays} days.</p> : null} /></div>
              </div>
              {prefs.zones.length && has("clocks") ? <WorldClocks zones={prefs.zones} now={now} /> : null}
            </>
          )}
        </div>
      )}
      {menu ? <AnchoredMenu x={menu.x} y={menu.y} items={menuFor(menu.event)} onClose={() => setMenu(null)} /> : null}
      <AskDialog actions={actions} />
    </div>
  );
}
