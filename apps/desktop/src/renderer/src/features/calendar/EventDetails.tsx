import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlignLeft, ArrowLeft, ArrowUpRight, Bell, CalendarDays, Check, ChevronRight, Circle, CircleCheck, CircleHelp, CircleX, Copy, ExternalLink, Hash, Link2, Mail, MapPin, Pencil, Repeat, Trash2, Users, Video, X } from "lucide-react";
import clsx from "clsx";
import type { CalendarEvent, CalendarInfo, InviteResponse, RsvpResponse } from "@flint/core";
import { openExternal } from "../../lib/host";
import { Avatar, Button, IconButton } from "../../ui";
import { openComposer } from "../compose/composerStore";
import { alertsText } from "./alerts";
import { AlertPick } from "./ComposerPicks";
import { dayOf, dayText, daysOf, lengthText, relativeDay, spanText, timeText, whenText } from "./dates";
import { colorVar, mapsUrl, meetingId } from "./look";
import styles from "./EventDetails.module.css";

const I = { size: 15, strokeWidth: 1.5 } as const;
export const RESPONSES: Record<InviteResponse, string> = { accepted: "Yes", tentative: "Maybe", declined: "No", "needs-action": "No answer" };
const MARKS: Record<InviteResponse, ReactNode> = { accepted: <CircleCheck {...I} />, tentative: <CircleHelp {...I} />, declined: <CircleX {...I} />, "needs-action": <Circle {...I} /> };
const ANSWERS: { value: RsvpResponse; label: string }[] = [{ value: "accepted", label: "Yes" }, { value: "tentative", label: "Maybe" }, { value: "declined", label: "No" }];
const GUESTS_SHOWN = 6;
const COPIED_MS = 1600;
const LINK = /(https?:\/\/[^\s<>"')\]]+)/g;
export type GuestMail = { to: { name: string; address: string }[]; subject: string; html?: string };

/** Notes as text, with links that open in the browser. */
export const Linked = ({ text }: { text: string }) => <>{text.split(LINK).map((part, i) => (i % 2 ? <a key={i} href={part} onClick={(e) => { e.preventDefault(); openExternal(part); }}>{part.replace(/^https?:\/\/(www\.)?/, "")}</a> : part))}</>;

const Row = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => <div className={styles.row}><span className={styles.icon}>{icon}</span><div className={styles.value}>{children}</div></div>;
const hostOf = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };

/** The day and the time on lines of their own; an event over several days has one line. */
function When({ event: e, now }: { event: CalendarEvent; now: number }) {
  const [a, b] = daysOf(e);
  if (a !== b) return <p className={styles.when}>{e.allDay ? `${dayText(a, { weekday: "short", month: "short", day: "numeric" })} – ${dayText(b, { weekday: "short", month: "short", day: "numeric" })}` : whenText(e, dayOf(now))}</p>;
  return <p className={styles.when}>{relativeDay(a, dayOf(now))}<br />{e.allDay ? "All day" : e.end > e.start ? <>{spanText(e.start, e.end)}<span> · {lengthText(Math.round((e.end - e.start) / 60_000))}</span></> : timeText(e.start)}</p>;
}

/** An event, in the calendar's side panel and in the menu bar's card: what and when, then the call, the people and the notes, with what can be done at the bottom. */
export function EventDetails({ event: e, calendar, now, onClose, onEdit, onDelete, onAnswer, onAlerts, usualAlerts, onMail, onFlint, onMailGuests = (m) => openComposer({ mode: "new", ...m }) }: {
  event: CalendarEvent; calendar: CalendarInfo | undefined; now: number; onClose?: () => void; onEdit: () => void; onDelete: () => void; onAnswer: (r: RsvpResponse) => void;
  onAlerts: (minutes: number[] | null) => void;
  usualAlerts: readonly number[];
  /** Finds the mail about this event. */
  onMail?: () => void;
  /** Shows it in the main window's calendar. */
  onFlint?: () => void;
  onMailGuests?: (mail: GuestMail) => void;
}) {
  const [all, setAll] = useState(false);
  const [alerting, setAlerting] = useState(false);
  const [copied, setCopied] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const others = e.guests.filter((g) => !g.isYou);
  const guests = [...e.guests].sort((a, b) => Number(b.isOrganizer) - Number(a.isOrganizer) || Number(b.isYou) - Number(a.isYou));
  const id = meetingId(e);
  const url = e.conference?.url;
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => { setCopied(what); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(""), COPIED_MS); }, () => undefined);
  const copyButton = (what: string, label: string, text: string, icon: ReactNode) => <IconButton label={copied === what ? "Copied" : label} onClick={() => copy(text, what)}>{copied === what ? <Check {...I} className={styles.ok} /> : icon}</IconButton>;
  const mail = (html?: string) => onMailGuests({ to: others.map(({ name, address }) => ({ name, address })), subject: e.title, ...(html ? { html } : {}) });
  // An all-day event has no usual alerts: five minutes before midnight helps nobody.
  const usual = e.allDay ? [] : usualAlerts;
  const alerts = e.alerts ?? usual;
  const near = !e.allDay && e.start - now < 30 * 60_000 && e.end > now;
  if (alerting) return (
    <div className={styles.details}>
      <header className={styles.back}><IconButton label="Back to the event" onClick={() => setAlerting(false)}><ArrowLeft {...I} /></IconButton><h2>Alerts</h2></header>
      <div className={clsx(styles.body, styles.alerts)} data-scroll><AlertPick value={e.alerts} usual={usual} onChange={onAlerts} /></div>
    </div>
  );
  return (
    <div className={styles.details} style={colorVar(calendar?.color)}>
      <div className={styles.body} data-scroll>
        <div className={styles.all}>
          <header className={styles.head}>
            <h2 className={styles.title}>{e.title}</h2>
            {onClose ? <IconButton label="Close" shortcut="Escape" onClick={onClose}><X {...I} /></IconButton> : null}
          </header>
          {calendar ? <span className={styles.calendar}><i />{calendar.name}{e.busy ? "" : " · shown as free"}</span> : null}
          <When event={e} now={now} />
          {e.repeats ? <p className={styles.repeat}><Repeat size={12} strokeWidth={1.75} /> {e.repeatText ?? "Repeats"}</p> : null}
          {e.status === "cancelled" ? <p className={styles.cancelled}>This event was cancelled.</p> : null}

          {url || e.yourResponse ? (
            <section className={styles.part}>
              {url ? (
                <div className={styles.call}>
                  <button type="button" className={clsx(styles.join, near && styles.near)} aria-label={`Join ${e.conference!.label}`} onClick={() => openExternal(url)}>
                    <span className={styles.tile}><Video size={16} strokeWidth={1.75} /></span>
                    <span className={styles.where}><b>Join {e.conference!.label}</b><small>{hostOf(url)}</small></span>
                    <ArrowUpRight size={14} strokeWidth={1.75} />
                  </button>
                  {copyButton("link", "Copy link", url, <Link2 {...I} />)}
                  {id ? copyButton("id", `Copy meeting ID ${id}`, id, <Hash {...I} />) : null}
                </div>
              ) : null}
              {e.yourResponse ? (
                <div className={styles.answer}>
                  <span>Going?</span>
                  <div className={styles.answers} role="radiogroup" aria-label="Your answer">{ANSWERS.map((a) => <button key={a.value} type="button" role="radio" aria-checked={e.yourResponse === a.value} onClick={() => { if (e.yourResponse !== a.value) onAnswer(a.value); }}>{a.label}</button>)}</div>
                </div>
              ) : null}
            </section>
          ) : null}

          <section className={styles.part}>
            {e.location ? <Row icon={<MapPin {...I} />}><a href={mapsUrl(e.location)} onClick={(x) => { x.preventDefault(); openExternal(mapsUrl(e.location!)); }}>{e.location}</a></Row> : null}
            {guests.length ? (
              <Row icon={<Users {...I} />}>
                <div className={styles.guestHead}>{guests.length} {guests.length === 1 ? "guest" : "guests"}<span> · {guests.filter((g) => g.response === "accepted").length} yes</span></div>
              </Row>
            ) : null}
            {guests.length ? (
              <div className={styles.people}>
                <ul className={styles.guests}>
                  {(all ? guests : guests.slice(0, GUESTS_SHOWN)).map((g) => (
                    <li key={g.address} title={g.address}>
                      <Avatar address={g.address} name={g.name} size={24} />
                      <span className={styles.guest}>{g.isYou ? "You" : g.name || g.address}{g.isOrganizer ? <span> · organizer</span> : g.optional ? <span> · optional</span> : null}</span>
                      <span className={clsx(styles.mark, styles[g.response])} role="img" aria-label={RESPONSES[g.response]} title={RESPONSES[g.response]}>{MARKS[g.response]}</span>
                    </li>
                  ))}
                </ul>
                {guests.length > GUESTS_SHOWN ? <button type="button" className={styles.link} onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show ${guests.length - GUESTS_SHOWN} more`}</button> : null}
                {others.length ? (
                  <div className={styles.mail}>
                    <Button size="sm" variant="ghost" icon={<Mail size={14} strokeWidth={1.5} />} onClick={() => mail()}>Email guests</Button>
                    {near ? <Button size="sm" variant="ghost" onClick={() => mail("<p>I'm running about 5 minutes late.</p>")}>Running late</Button> : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            {e.description ? <Row icon={<AlignLeft {...I} />}><div className={styles.notes}><Linked text={e.description} /></div></Row> : null}
            {e.status === "cancelled" ? null : (
              <button type="button" className={clsx(styles.row, styles.pick)} aria-label={`Alerts: ${alertsText(alerts)}`} onClick={() => setAlerting(true)}><span className={styles.icon}><Bell {...I} /></span><span className={styles.value}>{alertsText(alerts)}</span><ChevronRight size={14} strokeWidth={1.5} /></button>
            )}
            {onMail ? <button type="button" className={clsx(styles.row, styles.pick)} onClick={onMail}><span className={styles.icon}><Mail {...I} /></span><span className={styles.value}>Find related mail</span><ChevronRight size={14} strokeWidth={1.5} /></button> : null}
          </section>
        </div>
      </div>
      <footer className={styles.foot}>
        {e.editable ? <Button size="sm" variant="ghost" icon={<Pencil size={13} strokeWidth={1.5} />} onClick={onEdit}>Edit</Button> : null}
        {onFlint ? <Button size="sm" variant="ghost" icon={<CalendarDays size={13} strokeWidth={1.5} />} onClick={onFlint}>Open in Penfold</Button> : null}
        {e.link ? <IconButton label="Open in Google Calendar" onClick={() => openExternal(e.link!)}><ExternalLink {...I} /></IconButton> : null}
        {copyButton("all", "Copy details", [e.title, whenText(e, dayOf(now)), e.location, url].filter(Boolean).join("\n"), <Copy {...I} />)}
        <span className={styles.space} />
        {calendar?.writable ? <IconButton label={e.editable ? "Delete" : "Remove from my calendar"} className={styles.delete} onClick={onDelete}><Trash2 {...I} /></IconButton> : null}
      </footer>
    </div>
  );
}
