import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { ALERT_CHOICES, ALERTS_MAX, alertText, toggleAlert } from "../../calendar/alerts";
import { CalendarList } from "../../calendar/CalendarList";
import { DayIcon } from "../../calendar/DayIcon";
import type { CalendarEvent, CalendarInfo, CalendarSettings } from "@flint/core";
import { MENU_BAR_ITEMS, PANEL_PARTS, type MenuBarItem, type PanelPart } from "@flint/core/calendar/types";
import { menuBarText } from "@flint/core/calendar/menuBar";
import { flint } from "../../../lib/api";
import { Button, FlintMark, IconButton, Input, SectionLabel, Select, SettingsRow, useToast } from "../../../ui";
import { SelectRow, ToggleRow } from "../fields";
import { useSettingsStore } from "../settingsStore";
import { ShortcutButton } from "../ShortcutButton";
import { errorText } from "../useAccounts";
import { useMacCalendars } from "./useMacCalendars";
import base from "../settings.module.css";
import styles from "./CalendarPrefs.module.css";

const ITEM_LABEL: Record<MenuBarItem, string> = {
  icon: "Icon", date: "Date", event: "Event name", countdown: "Countdown", left: "Events left", week: "Week number", time: "Time", clock: "World clock", day: "Day passed", year: "Year passed",
};
const PART_LABEL: Record<PanelPart, string> = { greeting: "Greeting", month: "Month", dots: "Dots on busy days", invitations: "Invitations", filters: "Filters", places: "Places", clocks: "World clocks" };
const DAYS = [3, 7, 14, 30].map((value) => ({ value, label: value === 7 ? "A week" : value === 14 ? "2 weeks" : value === 30 ? "A month" : `${value} days` }));
const LENGTHS = [15, 30, 45, 60, 90].map((value) => ({ value, label: value < 60 ? `${value} min` : value === 60 ? "1 hour" : "1.5 hours" }));
const MAX_ZONES = 4;
const zoneName = (z: string) => z.replaceAll("_", " ").split("/").reverse().join(", ");

/** Made-up events, so the sample line always has something to show. */
function sample(now: number): CalendarEvent[] {
  const at = (id: string, title: string, from: number) => ({ id, title, start: now + from * 60_000, end: now + (from + 30) * 60_000, allDay: false, status: "confirmed", yourResponse: null, conference: null, guests: [], alerts: null }) as unknown as CalendarEvent;
  return [at("1", "Design review", 12), at("2", "Lunch", 60)];
}

/** Every calendar setting. In the menu bar panel, what the panel and the menu bar show comes first. */
export function CalendarPrefs({ inPanel = false }: { inPanel?: boolean }) {
  const { settings, save: saveAll } = useSettingsStore();
  const toast = useToast();
  const c = settings.calendar;
  const save = (calendar: Partial<CalendarSettings>) => void saveAll({ calendar });
  const [calendars, setCalendars] = useState<CalendarInfo[]>([]);
  const mac = useMacCalendars();
  const [marker, setMarker] = useState({ date: "", label: "" });
  const read = () => void flint.listCalendars().then(setCalendars, () => undefined);
  useEffect(() => { read(); return flint.subscribe((e) => { if (e.type === "calendar") read(); }); }, []);

  const setCalendar = (id: string, patch: { visible?: boolean; color?: string }) => {
    setCalendars((all) => all.map((k) => (k.id === id ? { ...k, ...patch } : k)));
    void flint.updateCalendar(id, patch).catch((err: unknown) => { read(); toast.show({ message: errorText(err, "Couldn't change that calendar. Try again."), level: "error" }); });
  };
  const toggleItem = (i: MenuBarItem) => {
    const next = c.menuBarItems.includes(i) ? c.menuBarItems.filter((x) => x !== i) : [...c.menuBarItems, i];
    save({ menuBarItems: next.length ? next : ["icon"] });
  };
  const togglePart = (p: PanelPart) => save({ panelParts: PANEL_PARTS.filter((x) => (x === p ? !c.panelParts.includes(x) : c.panelParts.includes(x))) });
  const addMarker = () => { save({ markers: [...c.markers, { date: marker.date, label: marker.label.trim() }].sort((a, b) => a.date.localeCompare(b.date)) }); setMarker({ date: "", label: "" }); };
  const writable = calendars.filter((k) => k.writable && k.kind !== "reminders");
  const text = menuBarText(sample(Date.now()), c, Date.now());

  const lists = mac.available || calendars.length ? (
      <div className={base.group}>
        <SectionLabel className={base.groupLabel}>Calendars to show</SectionLabel>
        {mac.available ? (
          <ToggleRow title="This Mac" description={mac.blocked ? "macOS is blocking this. Turn on Penfold in System Settings, Privacy & Security, Calendars." : "Calendars and reminders from Apple Calendar. They stay on this Mac."} checked={c.macCalendars && !mac.blocked} disabled={mac.blocked} onChange={(on) => (on ? void mac.turnOn() : save({ macCalendars: false }))} />
        ) : null}
        {calendars.length ? <div className={styles.lists}><CalendarList calendars={calendars} onChange={setCalendar} /></div> : null}
      </div>
  ) : null;
  const yours = (
      <div className={base.group}>
        <SectionLabel className={base.groupLabel}>Events</SectionLabel>
        {writable.length ? <SelectRow title="New events go to" value={c.defaultCalendarId ?? ""} choices={[{ value: "", label: "Main calendar" }, ...writable.map((k) => ({ value: k.id, label: k.name }))]} onChange={(v) => save({ defaultCalendarId: v || null })} /> : null}
        <SelectRow title="New events last" value={c.defaultMinutes} choices={LENGTHS} onChange={(defaultMinutes) => save({ defaultMinutes })} />
        <SelectRow title="Week starts on" value={c.weekStart} choices={[{ value: "system", label: "Same as this Mac" }, { value: "sunday", label: "Sunday" }, { value: "monday", label: "Monday" }, { value: "saturday", label: "Saturday" }]} onChange={(weekStart) => save({ weekStart })} />
        <ToggleRow title="Week numbers" checked={c.weekNumbers} onChange={(weekNumbers) => save({ weekNumbers })} />
        <ToggleRow title="Declined events" description="Keep showing events you said no to, crossed out." checked={c.showDeclined} onChange={(showDeclined) => save({ showDeclined })} />
        <ToggleRow title="Hide empty days in lists" checked={c.hideEmptyDays} onChange={(hideEmptyDays) => save({ hideEmptyDays })} />
      </div>
  );
  const alerts = (
      <div className={base.group}>
        <SectionLabel className={base.groupLabel}>Alerts</SectionLabel>
        <SelectRow title="Before an event" description={c.alertStyle === "window" ? "A bar at the bottom of the screen, over any app, with Join and snooze." : undefined} value={c.alertStyle} choices={[{ value: "window", label: "Reminder bar" }, { value: "notification", label: "Notification" }, { value: "off", label: "Nothing" }]} onChange={(alertStyle) => save({ alertStyle })} />
        {c.alertStyle === "off" ? null : (
          <>
            <div className={styles.items} role="group" aria-label="Alert me">
              <p>{c.alertMinutes.length ? `Alert me, up to ${ALERTS_MAX} times. Any event can have its own alerts instead.` : "Only events with their own alerts will alert you."}</p>
              <div className={styles.chips}>{[...new Set([...ALERT_CHOICES, ...c.alertMinutes])].sort((a, b) => a - b).map((m) => <button key={m} type="button" aria-pressed={c.alertMinutes.includes(m)} disabled={!c.alertMinutes.includes(m) && c.alertMinutes.length >= ALERTS_MAX} onClick={() => save({ alertMinutes: toggleAlert(c.alertMinutes, m) })}>{alertText(m)}</button>)}</div>
            </div>
            <ToggleRow title="Soft sound" checked={c.alertSound} onChange={(alertSound) => save({ alertSound })} />
            {c.alertStyle === "window" ? <ToggleRow title="Blur the screen behind the bar" checked={c.alertBlur} onChange={(alertBlur) => save({ alertBlur })} /> : null}
            <ToggleRow title="Only meetings" description="Skip events without a video link or other people." checked={c.alertMeetingsOnly} onChange={(alertMeetingsOnly) => save({ alertMeetingsOnly })} />
          </>
        )}
      </div>
  );
  const bar = (
      <div className={base.group}>
        <SectionLabel className={base.groupLabel}>{inPanel ? "Menu bar" : "In the menu bar"}</SectionLabel>
        <div className={styles.items}>
          <p>What it shows, in the order you pick</p>
          <div className={styles.bar} aria-label="How it looks">{c.menuBarItems.includes("icon") || !text ? (c.menuBarIcon === "day" ? <DayIcon day={new Date().getDate()} /> : <FlintMark size={13} />) : null}{text}</div>
          <div className={styles.chips}>
            {MENU_BAR_ITEMS.map((i) => { const n = c.menuBarItems.indexOf(i); return <button key={i} type="button" aria-pressed={n >= 0} onClick={() => toggleItem(i)}>{n >= 0 ? <b>{n + 1}</b> : null}{ITEM_LABEL[i]}</button>; })}
          </div>
          {c.menuBarItems.includes("clock") && !c.zones.length ? <p>Add a city under World clocks to see its time here.</p> : null}
        </div>
        <SelectRow title="Icon" value={c.menuBarIcon} choices={[{ value: "day", label: "Today's date" }, { value: "mark", label: "Penfold" }]} onChange={(menuBarIcon) => save({ menuBarIcon })} />
        <SettingsRow title="Open it from any app"><ShortcutButton label="Open shortcut" value={c.panelShortcut} onChange={(panelShortcut) => save({ panelShortcut })} /></SettingsRow>
        <SettingsRow title="Join the next meeting" description="Works in any app."><ShortcutButton label="Join shortcut" value={c.joinShortcut} onChange={(joinShortcut) => save({ joinShortcut })} /></SettingsRow>
      </div>
  );
  const panel = (
      <div className={base.group}>
        <SectionLabel className={base.groupLabel}>{inPanel ? "This panel" : "The menu bar calendar"}</SectionLabel>
        <div className={styles.items}>
          <p>Parts to show</p>
          <div className={styles.chips}>{PANEL_PARTS.map((p) => <button key={p} type="button" aria-pressed={c.panelParts.includes(p)} onClick={() => togglePart(p)}>{PART_LABEL[p]}</button>)}</div>
        </div>
        <SelectRow title="Days ahead" value={c.panelDays} choices={DAYS} onChange={(panelDays) => save({ panelDays })} />
      </div>
  );
  const clocks = (
      <div className={base.group}>
        <SectionLabel className={base.groupLabel}>World clocks</SectionLabel>
        {c.zones.map((z) => <div key={z} className={styles.line}><span>{zoneName(z)}</span><IconButton label={`Remove ${zoneName(z)}`} onClick={() => save({ zones: c.zones.filter((x) => x !== z) })}><X size={14} strokeWidth={1.5} /></IconButton></div>)}
        {c.zones.length < MAX_ZONES ? (
          <SettingsRow title="Add a city" description="Its time shows beside the hours and in the menu bar calendar.">
            <Select aria-label="Add a city" value="" onChange={(e) => save({ zones: [...c.zones, e.target.value] })}>
              <option value="" disabled>Choose…</option>
              {Intl.supportedValuesOf("timeZone").filter((z) => z.includes("/") && !c.zones.includes(z)).map((z) => <option key={z} value={z}>{zoneName(z)}</option>)}
            </Select>
          </SettingsRow>
        ) : null}
      </div>
  );
  const marked = (
      <div className={base.group}>
        <SectionLabel className={base.groupLabel}>Marked days</SectionLabel>
        {c.markers.map((m, n) => <div key={`${m.date}${n}`} className={styles.line}><span>{m.label}</span><time>{new Date(`${m.date}T12:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</time><IconButton label={`Remove ${m.label}`} onClick={() => save({ markers: c.markers.filter((x) => x !== m) })}><X size={14} strokeWidth={1.5} /></IconButton></div>)}
        <form className={styles.add} onSubmit={(e) => { e.preventDefault(); if (marker.date && marker.label.trim()) addMarker(); }}>
          <Input aria-label="Name of the day" placeholder="A deadline, a trip, a birthday" maxLength={80} value={marker.label} onChange={(e) => setMarker({ ...marker, label: e.target.value })} />
          <Input aria-label="Date" type="date" value={marker.date} onChange={(e) => setMarker({ ...marker, date: e.target.value })} />
          <Button variant="ghost" type="submit" disabled={!marker.date || !marker.label.trim()}>Mark</Button>
        </form>
      </div>
  );
  return inPanel ? <>{bar}{panel}{lists}{yours}{alerts}{clocks}{marked}</> : <>{lists}{alerts}{yours}<div className={base.group}><SectionLabel className={base.groupLabel}>Menu bar</SectionLabel><ToggleRow title="Show in the menu bar" description="Your day, invitations to answer and new events, from any app." checked={c.menuBar} onChange={(menuBar) => save({ menuBar })} /></div>{c.menuBar ? <>{bar}{panel}</> : null}{clocks}{marked}</>;
}
