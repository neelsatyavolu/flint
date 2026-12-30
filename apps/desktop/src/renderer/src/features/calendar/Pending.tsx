import { useState } from "react";
import { Repeat, TriangleAlert } from "lucide-react";
import clsx from "clsx";
import type { PendingInvitation, RsvpResponse } from "@flint/core";
import { useNow } from "../home/useNow";
import { addDays, dayOf, whenText } from "./dates";
import styles from "./Pending.module.css";

const ANSWERS: { value: RsvpResponse; label: string }[] = [{ value: "accepted", label: "Yes" }, { value: "tentative", label: "Maybe" }, { value: "declined", label: "No" }];
const SHOWN = 3;

/** Invitations nobody has answered, answered here. */
export function Pending({ list, onAnswer, onOpen, compact }: { list: PendingInvitation[]; onAnswer: (p: PendingInvitation, r: RsvpResponse) => void; onOpen: (p: PendingInvitation) => void; compact?: boolean }) {
  const today = dayOf(useNow());
  const [all, setAll] = useState(false);
  if (list.length === 0) return null;
  return (
    <section className={clsx(styles.pending, compact && styles.compact)} aria-label="Invitations to answer">
      <h3 className={styles.head}>{list.length === 1 ? "1 invitation" : `${list.length} invitations`}</h3>
      {(all ? list : list.slice(0, SHOWN)).map((p) => (
        <div key={p.uid} className={styles.card}>
          <button type="button" className={styles.what} onClick={() => onOpen(p)}>
            <span className={styles.title}>{p.title}</span>
            <span className={styles.sub}>{whenText({ ...p, endDate: p.startDate ? addDays(p.startDate, 1) : null }, today)}{p.repeats ? <Repeat size={11} strokeWidth={1.75} aria-label="Repeats" /> : null}</span>
            {p.organizer ? <span className={styles.sub}>{p.organizer.name || p.organizer.address}</span> : null}
            {p.clashes.length ? <span className={styles.clash}><TriangleAlert size={12} strokeWidth={1.75} /> Same time as {p.clashes[0]}{p.clashes.length > 1 ? ` and ${p.clashes.length - 1} more` : ""}</span> : null}
          </button>
          <div className={styles.answers} role="group" aria-label={`Answer ${p.title}`}>{ANSWERS.map((a) => <button key={a.value} type="button" onClick={() => onAnswer(p, a.value)}>{a.label}</button>)}</div>
        </div>
      ))}
      {list.length > SHOWN ? <button type="button" className={styles.more} onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show ${list.length - SHOWN} more`}</button> : null}
    </section>
  );
}
