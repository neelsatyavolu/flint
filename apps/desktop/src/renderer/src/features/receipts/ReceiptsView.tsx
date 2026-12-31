import { useMemo, useState } from "react";
import { CheckCheck, RefreshCw } from "lucide-react";
import clsx from "clsx";
import type { ReceiptDetail, ReceiptRecipient, TrackedMessage } from "@flint/core";
import { flint } from "../../lib/api";
import { useFlintQuery } from "../../lib/hooks";
import { dateGroupLabel, displayName, formatListTime } from "../../lib/format";
import { Reveal } from "../../lib/motion";
import { Avatar, Button, EmptyState, IconButton, SectionLabel, SegmentedControl, SkeletonRows, useToast } from "../../ui";
import { PaneHeader } from "../../shell/PaneHeader";
import { navStore } from "../../state/nav";
import { eventLine, receiptHeadline, receiptMarker, receiptTime, receiptTone, recipientStatusLine } from "../../state/receiptText";
import styles from "./ReceiptsView.module.css";

type Filter = "all" | "opened" | "unopened";
const FILTERS = [
  { value: "all" as const, label: "All" },
  { value: "opened" as const, label: "Opened" },
  { value: "unopened" as const, label: "Not opened" },
];

const nameOf = (r: { name: string; email: string }): string => displayName({ name: r.name, address: r.email });

/** "Opened 3 times" once the opens are listed under the name; otherwise the full status line. */
function personStatus(r: ReceiptRecipient, opens: number): string {
  if (r.status !== "opened" || opens === 0) return recipientStatusLine(r);
  const times = opens === 1 ? "Opened once" : `Opened ${opens} times`;
  return r.possiblyForwarded ? `${times} · may have been forwarded` : times;
}

/** Each recipient with their status, and what was seen of them under it, newest first. */
function People({ item, data }: { item: TrackedMessage; data: ReceiptDetail | undefined }) {
  return (
    <ul className={styles.people}>
      {(data?.recipients ?? item.recipients).map((r) => {
        const events = (data?.events ?? []).filter((e) => e.email.toLowerCase() === r.email.toLowerCase()).sort((a, b) => b.at - a.at);
        const tone = receiptTone(r.status);
        return (
          <li key={r.email} className={styles.person}>
            <Avatar address={r.email} name={r.name} size={24} />
            <span className={styles.personName}>{nameOf(r)}</span>
            <span className={clsx("t-data", styles.personStatus, tone === "ok" && styles.read)} title={r.status === "sent" ? "Images may be blocked or cached (Gmail, Outlook), so an open can go undetected." : undefined}>
              {personStatus(r, events.filter((e) => e.counted && e.kind === "open").length)}
            </span>
            {events.length > 0 ? (
              <ol className={styles.events}>
                {events.map((ev, i) => (
                  <li key={`${ev.at}-${i}`} className={clsx("t-data", styles.event, !ev.counted && styles.muted)}>
                    <span className={styles.eventText}>{eventLine(ev)}</span>
                    <time className={styles.eventTime}>{receiptTime(ev.at)}</time>
                  </li>
                ))}
              </ol>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** One sent message like a row of the mail list: who it went to, its subject, and whether it was read. It opens to the details. */
function TrackedRow({ item, now }: { item: TrackedMessage; now: number }) {
  const [open, setOpen] = useState(false);
  const marker = receiptMarker(item.summary);
  const query = useFlintQuery((api) => api.getReceipt(item.trackedId), [item.trackedId], { refetchOn: ["receipt"], enabled: open, mail: false });
  const [first, second] = item.recipients;
  return (
    <li>
      <button type="button" className={styles.row} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {first && second ? (
          <span className={styles.pair}>
            <Avatar address={first.email} name={first.name} size={24} />
            <Avatar address={second.email} name={second.name} size={24} />
          </span>
        ) : first ? <Avatar address={first.email} name={first.name} size={36} /> : null}
        <span className={styles.text}>
          <span className={styles.line}>
            <span className={styles.names}>{item.recipients.map(nameOf).join(", ")}</span>
            <span className={clsx("t-data", styles.status, marker.read && styles.read)}>{marker.read ? <CheckCheck size={14} strokeWidth={1.75} aria-hidden /> : null}{receiptHeadline(item, now)}</span>
          </span>
          <span className={styles.line}>
            <span className={styles.subject}>{item.subject || "(no subject)"}</span>
            <span className={clsx("t-data", styles.sent)}>Sent {formatListTime(item.sentAt, now)}</span>
          </span>
        </span>
      </button>
      <Reveal open={open}>
        <div className={styles.detail}>
          <People item={item} data={query.data} />
          {!query.data && query.error ? <p className={clsx("t-data", styles.muted)}>Couldn't load what happened. <Button size="sm" variant="ghost" onClick={query.refetch}>Try again</Button></p> : null}
          {item.threadId !== null ? (
            <Button size="sm" variant="ghost" className={styles.openThread} onClick={() => navStore.getState().openThread(item.threadId!, { fromOutside: true })}>Open conversation</Button>
          ) : null}
        </div>
      </Reveal>
    </li>
  );
}

/** Read receipts: tracked sent mail with per-recipient status. */
export function ReceiptsView() {
  const [filter, setFilter] = useState<Filter>("all");
  const [refreshing, setRefreshing] = useState(false);
  const toast = useToast();
  const { data, error, loading, refetch } = useFlintQuery((api) => api.listTracked({ limit: 100, status: filter === "all" ? undefined : filter }), [filter], { refetchOn: ["receipt"], mail: false });
  const now = Date.now();
  const groups = useMemo(() => {
    const byLabel = new Map<string, TrackedMessage[]>();
    for (const t of data ?? []) {
      const label = dateGroupLabel(t.sentAt);
      byLabel.set(label, [...(byLabel.get(label) ?? []), t]);
    }
    return [...byLabel];
  }, [data]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await flint.refreshReceipts();
      refetch();
    } catch {
      toast.show({ message: "Couldn't reach the receipts service. Try again.", level: "error" });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className={styles.view}>
      <PaneHeader title="Read receipts">
        <SegmentedControl label="Filter" options={FILTERS} value={filter} onChange={setFilter} />
        <IconButton label="Refresh" onClick={() => void refresh()}><RefreshCw size={16} strokeWidth={1.5} className={clsx(refreshing && styles.spin)} /></IconButton>
      </PaneHeader>
      <div className={styles.scroll}>
        {!data && loading ? (
          <SkeletonRows count={6} />
        ) : !data && error ? (
          <EmptyState
            title="Couldn't load read statuses."
            description={error.message}
            action={<Button size="sm" variant="secondary" onClick={refetch}>Try again</Button>}
            markSize={48}
          />
        ) : data && data.length === 0 ? (
          <EmptyState
            title={filter === "all" ? "No tracked mail yet." : filter === "opened" ? "Nothing opened yet." : "Everything has been opened."}
            description={filter === "all" ? "Turn on the eye in the composer to see who opens your mail." : undefined}
            markSize={48}
          />
        ) : (
          <div className={styles.column}>
            {groups.map(([label, items]) => (
              <section key={label} className={styles.group}>
                <SectionLabel as="h2" className={styles.groupLabel}>{label}</SectionLabel>
                <ul>{items.map((t) => <TrackedRow key={t.trackedId} item={t} now={now} />)}</ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
