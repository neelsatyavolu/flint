import { useState, type ReactNode } from "react";
import { AlignLeft, Bell, CalendarDays, ChevronDown, Copy, ExternalLink, Link2, Mail, MapPin, Pencil, Repeat, Trash2, Users, Video, X } from "lucide-react";
import clsx from "clsx";
import type { CalendarEvent, CalendarInfo, InviteResponse, RsvpResponse } from "@flint/core";
import { openExternal } from "../../lib/host";
import { Avatar, Button, IconButton, Popover, useToast } from "../../ui";
import { openComposer } from "../compose/composerStore";
import { alertsText } from "./alerts";
import { AlertPick } from "./ComposerPicks";
import { dayOf, whenText } from "./dates";
import { colorVar, mapsUrl, meetingId } from "./look";
import styles from "./EventDetails.module.css";

const I = { size: 15, strokeWidth: 1.5 } as const;
export const RESPONSES: Record<InviteResponse, string> = { accepted: "Yes", tentative: "Maybe", declined: "No", "needs-action": "No answer" };
const ANSWERS: { value: RsvpResponse; label: string }[] = [{ value: "accepted", label: "Yes" }, { value: "tentative", label: "Maybe" }, { value: "declined", label: "No" }];
const GUESTS_SHOWN = 6;
const LINK = /(https?:\/\/[^\s<>"')\]]+)/g;

/** Notes as text, with links that open in the browser. */
export const Linked = ({ text }: { text: string }) => <>{text.split(LINK).map((part, i) => (i % 2 ? <a key={i} href={part} onClick={(e) => { e.preventDefault(); openExternal(part); }}>{part.replace(/^https?:\/\/(www\.)?/, "")}</a> : part))}</>;

const Row = ({ icon, children, top }: { icon: ReactNode; children: ReactNode; top?: boolean }) => <div className={clsx(styles.row, top && styles.top)}><span className={styles.icon}>{icon}</span><div className={styles.value}>{children}</div></div>;

export function EventDetails({ event: e, calendar, now, onClose, onEdit, onDelete, onAnswer, onAlerts, usualAlerts, onMail }: {
  event: CalendarEvent; calendar: CalendarInfo | undefined; now: number; onClose: () => void; onEdit: () => void; onDelete: () => void; onAnswer: (r: RsvpResponse) => void;
  onAlerts: (minutes: number[] | null) => void;
  usualAlerts: readonly number[];
  /** Finds the mail about this event. */
  onMail?: () => void;
}) {
  const toast = useToast();
  const [all, setAll] = useState(false);
  const others = e.guests.filter((g) => !g.isYou);
  const guests = [...e.guests].sort((a, b) => Number(b.isOrganizer) - Number(a.isOrganizer) || Number(b.isYou) - Number(a.isYou));
  const id = meetingId(e);
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => toast.show({ message: `${what} copied`, timeout: 2000 }));
  const mail = (extra: string) => openComposer({ mode: "new", to: others.map(({ name, address }) => ({ name, address })), subject: e.title, ...(extra ? { html: `<p>${extra}</p>` } : {}) });
  // An all-day event has no usual alerts: five minutes before midnight helps nobody.
  const usual = e.allDay ? [] : usualAlerts;
  const alerts = e.alerts ?? usual;
  const near = !e.allDay && e.start - now < 30 * 60_000 && e.end > now;
  return (
    <div className={styles.details} style={colorVar(calendar?.color)}>
      <div className={styles.tools}>
        {e.link ? <IconButton label="Open in Google Calendar" onClick={() => openExternal(e.link!)}><ExternalLink {...I} /></IconButton> : null}
        {e.editable ? <IconButton label="Edit" onClick={onEdit}><Pencil {...I} /></IconButton> : null}
        {calendar?.writable ? <IconButton label={e.editable ? "Delete" : "Remove from my calendar"} onClick={onDelete}><Trash2 {...I} /></IconButton> : null}
        <span className={styles.space} />
        <IconButton label="Close" shortcut="Escape" onClick={onClose}><X {...I} /></IconButton>
      </div>
      <h2 className={styles.title}>{e.title}</h2>
      <p className={styles.when}>{whenText(e, dayOf(now))}</p>
      {e.repeats ? <p className={styles.repeat}><Repeat size={12} strokeWidth={1.75} /> {e.repeatText ?? "Repeats"}</p> : null}
      {e.status === "cancelled" ? <p className={styles.cancelled}>This event was cancelled.</p> : null}

      {e.conference?.url ? (
        <div className={styles.call}>
          <Button variant={near ? "primary" : "ghost"} icon={<Video {...I} />} onClick={() => openExternal(e.conference!.url!)}>Join {e.conference.label}</Button>
          <IconButton label="Copy link" onClick={() => copy(e.conference!.url!, "Link")}><Link2 {...I} /></IconButton>
          {id ? <IconButton label={`Copy meeting ID ${id}`} onClick={() => copy(id, "Meeting ID")}><Copy {...I} /></IconButton> : null}
        </div>
      ) : null}

      {e.yourResponse ? (
        <div className={styles.answer}>
          <span>Going?</span>
          <div className={styles.answers} role="radiogroup" aria-label="Your answer">{ANSWERS.map((a) => <button key={a.value} type="button" role="radio" aria-checked={e.yourResponse === a.value} onClick={() => { if (e.yourResponse !== a.value) onAnswer(a.value); }}>{a.label}</button>)}</div>
        </div>
      ) : null}

      {e.location ? <Row icon={<MapPin {...I} />}><a href={mapsUrl(e.location)} onClick={(x) => { x.preventDefault(); openExternal(mapsUrl(e.location!)); }}>{e.location}</a></Row> : null}
      {guests.length ? (
        <Row icon={<Users {...I} />} top>
          <div className={styles.guestHead}>{guests.length} {guests.length === 1 ? "guest" : "guests"}<span> · {guests.filter((g) => g.response === "accepted").length} yes</span></div>
          <ul className={styles.guests}>
            {(all ? guests : guests.slice(0, GUESTS_SHOWN)).map((g) => (
              <li key={g.address} title={g.address}>
                <Avatar address={g.address} name={g.name} size={24} />
                <span className={styles.guest}>{g.isYou ? "You" : g.name || g.address}{g.isOrganizer ? <span> · organizer</span> : g.optional ? <span> · optional</span> : null}</span>
                <span className={clsx(styles.response, g.response === "declined" && styles.declined)}>{RESPONSES[g.response]}</span>
              </li>
            ))}
          </ul>
          {guests.length > GUESTS_SHOWN ? <button type="button" className={styles.link} onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show ${guests.length - GUESTS_SHOWN} more`}</button> : null}
          {others.length ? (
            <div className={styles.mail}>
              <Button size="sm" variant="ghost" icon={<Mail size={14} strokeWidth={1.5} />} onClick={() => mail("")}>Email guests</Button>
              {near ? <Button size="sm" variant="ghost" onClick={() => mail("I'm running about 5 minutes late.")}>Running late</Button> : null}
            </div>
          ) : null}
        </Row>
      ) : null}
      {e.description ? <Row icon={<AlignLeft {...I} />} top><div className={styles.notes}><Linked text={e.description} /></div></Row> : null}
      {e.status === "cancelled" ? null : (
        <Row icon={<Bell {...I} />}>
          <Popover label="Alerts" className={styles.alerts} trigger={<button type="button" className={styles.pick} aria-label={`Alerts: ${alertsText(alerts)}`}>{alertsText(alerts)}<ChevronDown size={13} strokeWidth={1.5} /></button>}>
            <AlertPick value={e.alerts} usual={usual} onChange={onAlerts} />
          </Popover>
        </Row>
      )}
      {calendar ? <Row icon={<CalendarDays {...I} />}><span className={styles.calendar}><i />{calendar.name}{e.busy ? "" : " · shown as free"}</span></Row> : null}
      {onMail ? <button type="button" className={styles.link} onClick={onMail}>Find related mail</button> : null}
    </div>
  );
}
