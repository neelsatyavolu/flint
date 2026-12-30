import { Calendar } from "lucide-react";
import clsx from "clsx";
import type { InviteChip as Chip } from "@flint/core/types";
import { chipWhen, RESPONSE_LABEL } from "./inviteFormat";
import styles from "./InviteChip.module.css";

/** When the event is, on a thread row. Amber when it was updated, grey once answered, struck when cancelled. */
export function InviteChip({ invite, now }: { invite: Chip | undefined; now: number }) {
  // "Accepted: …" in the subject already says what a reply is.
  if (!invite || invite.state === "reply") return null;
  const answered = invite.state !== "cancelled" && invite.yourResponse !== "needs-action";
  const tone = invite.state === "cancelled" ? styles.cancelled : invite.state === "updated" ? styles.updated : answered || invite.state === "past" ? styles.quiet : "";
  const label = `${invite.title}, ${chipWhen(invite, now)}${answered ? `, ${RESPONSE_LABEL[invite.yourResponse]}` : ""}`;
  return <span className={clsx("t-data", styles.chip, tone)} title={label} aria-label={`Calendar invitation: ${label}`}><Calendar size={12} strokeWidth={1.75} aria-hidden />{chipWhen(invite, now)}</span>;
}
