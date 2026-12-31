import { useMemo, type JSX } from "react";
import { Paperclip } from "lucide-react";
import clsx from "clsx";
import type { Address, AgentActivity, Draft } from "@flint/core";
import { displayName, formatAddress, formatFileSize, formatListTime } from "../../lib/format";
import { useFlintQuery } from "../../lib/hooks";
import { htmlToText } from "../../lib/html";
import { Avatar, Button, Skeleton } from "../../ui";
import styles from "./ApprovalCard.module.css";

const PREVIEW_CHARS = 700;

type Props = {
  item: AgentActivity;
  /** The draft behind the queued send; null when the send can't be found, undefined while that is loading. */
  draftId: number | null | undefined;
  onDecide: (approve: boolean) => void;
};

function Copies({ label, list }: { label: string; list: Address[] }): JSX.Element | null {
  if (list.length === 0) return null;
  return <span className={styles.copies}>{label} {list.map(formatAddress).join(", ")}</span>;
}

/** The mail as it will arrive: who it goes to, its subject, its text. */
function Letter({ draft }: { draft: Draft }): JSX.Element {
  const text = useMemo(() => htmlToText(draft.html), [draft.html]);
  const cut = text.length > PREVIEW_CHARS;
  const first = draft.to[0];
  return (
    <>
      <div className={styles.to}>
        {first ? <Avatar address={first.address} name={first.name} size={32} /> : null}
        <div className={styles.people}>
          <span className={styles.name}>To {draft.to.length === 1 ? displayName(first!) : draft.to.map(formatAddress).join(", ") || "nobody"}</span>
          {draft.to.length === 1 && first!.name ? <span className={clsx("selectable", styles.copies)}>{first!.address}</span> : null}
          <Copies label="Cc" list={draft.cc} />
          <Copies label="Bcc" list={draft.bcc} />
        </div>
      </div>
      <h3 className={styles.subject}>{draft.subject || "(no subject)"}</h3>
      <div className={clsx("t-message selectable", styles.body)}>{text ? (cut ? `${text.slice(0, PREVIEW_CHARS).trimEnd()}…` : text) : "The message has no text."}</div>
      {draft.attachments.length > 0 ? (
        <ul className={styles.files} aria-label="Attachments">
          {draft.attachments.map((a) => (
            <li key={a.id} className={clsx("t-data", styles.file)}>
              <Paperclip size={12} strokeWidth={1.6} aria-hidden />
              <span className={styles.fileName}>{a.filename}</span>
              <span className={styles.fileSize}>{formatFileSize(a.size)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** A queued agent send, shown in full so it can be approved or denied without opening Drafts. */
export function ApprovalCard({ item, draftId, onDecide }: Props): JSX.Element {
  const draft = useFlintQuery((api) => api.getDraft(draftId as number), [draftId], { enabled: typeof draftId === "number", mail: false });
  return (
    <article className={styles.card} aria-label={item.summary}>
      {draft.data ? (
        <Letter draft={draft.data} />
      ) : draft.error || draftId === null ? (
        <>
          <h3 className={styles.subject}>{item.summary}</h3>
          <p className={styles.missing}>The draft behind this send could not be loaded. Check Scheduled before approving.</p>
        </>
      ) : (
        <div role="status" aria-label="Loading the message"><Skeleton width="60%" /><div style={{ height: 8 }} /><Skeleton width="85%" /></div>
      )}
      <footer className={styles.foot}>
        <span className={clsx("t-data", styles.meta)}>{item.agent} · {formatListTime(item.at)}</span>
        <Button size="sm" variant="ghost" onClick={() => onDecide(false)}>Deny</Button>
        <Button size="sm" variant="primary" onClick={() => onDecide(true)}>Approve and send</Button>
      </footer>
    </article>
  );
}
