import { useMemo, useState } from "react";
import { ChevronRight, Settings } from "lucide-react";
import { format } from "date-fns";
import clsx from "clsx";
import type { AgentActivity } from "@flint/core";
import { flint } from "../../lib/api";
import { useFlintQuery } from "../../lib/hooks";
import { dateGroupLabel } from "../../lib/format";
import { Reveal } from "../../lib/motion";
import { Button, EmptyState, IconButton, SectionLabel, SkeletonRows, useToast } from "../../ui";
import { PaneHeader } from "../../shell/PaneHeader";
import { navStore } from "../../state/nav";
import { ApprovalCard } from "./ApprovalCard";
import { describeReads, foldReads, groupActivity, isRead, scheduledIdOf, statusLabel, withPending, type ActivityEntry } from "./activityModel";
import { methodIcon } from "./methodIcon";
import styles from "./AgentActivityView.module.css";

type Decide = (item: AgentActivity, approve: boolean) => void;
const ICON = { size: 16, strokeWidth: 1.6 } as const;

/** Statuses worth a word. Done and approved say nothing: the line itself says it happened. */
const STATUS_TONE: Partial<Record<AgentActivity["status"], string>> = { error: styles.failed, denied: styles.denied };

/** One line per call: what kind it was, what happened, who, when. Calls that changed mail are darker than ones that only read it. */
function CallRow({ item }: { item: AgentActivity }) {
  const Icon = methodIcon(item.method);
  const tone = STATUS_TONE[item.status];
  return (
    <li className={styles.row} title={item.method}>
      <Icon {...ICON} className={styles.icon} aria-hidden />
      <span className={clsx(styles.summary, isRead(item.method) && styles.quiet)}>{item.summary}</span>
      <span className={styles.agent}>{item.agent}</span>
      {tone ? <span className={clsx("t-data", styles.status, tone)}>{statusLabel(item.status)}</span> : null}
      <time className={clsx("t-data", styles.time)}>{format(item.at, "h:mm a")}</time>
    </li>
  );
}

/** A burst of reads as one line; opens to show each call. */
function ReadsRow({ agent, items }: { agent: string; items: AgentActivity[] }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button type="button" className={clsx(styles.row, styles.fold)} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <ChevronRight {...ICON} className={clsx(styles.icon, styles.chevron, open && styles.turned)} aria-hidden />
        <span className={clsx(styles.summary, styles.quiet)}>{describeReads(items)}</span>
        <span className={styles.agent}>{agent} · {items.length} reads</span>
        <time className={clsx("t-data", styles.time)}>{format(items[0]!.at, "h:mm a")}</time>
      </button>
      <Reveal open={open}>
        <ul className={styles.calls}>
          {items.map((i) => (
            <li key={i.id} className={clsx("t-data", styles.call)} title={i.method}>
              <span className={styles.callText}>{i.summary}</span>
              <time className={styles.time}>{format(i.at, "h:mm a")}</time>
            </li>
          ))}
        </ul>
      </Reveal>
    </li>
  );
}

function Entry({ entry, draftOf, onDecide }: { entry: ActivityEntry; draftOf: (item: AgentActivity) => number | null | undefined; onDecide: Decide }) {
  if (entry.kind === "reads") return <ReadsRow agent={entry.agent} items={entry.items} />;
  const { item } = entry;
  if (item.status === "awaiting_approval") {
    return <li><ApprovalCard item={item} draftId={draftOf(item)} onDecide={(ok) => onDecide(item, ok)} /></li>;
  }
  return <CallRow item={item} />;
}

/** Timeline of every call agents made through the CLI and agent API, with Approve and Deny for queued sends. */
export function AgentActivityView() {
  const toast = useToast();
  const { data, error, loading, refetch } = useFlintQuery((api) => api.listAgentActivity({ limit: 100 }), [], { refetchOn: ["agent_activity", "send"], mail: false });
  // Pending approvals load on their own so a long run of reads can't push them off the recent page.
  const pending = useFlintQuery((api) => api.listAgentActivity({ status: "awaiting_approval", limit: 500 }), [], { refetchOn: ["agent_activity", "send"], mail: false });
  const scheduled = useFlintQuery((api) => api.listScheduled(), [], { refetchOn: ["send"], mail: false });
  const draftOf = (item: AgentActivity): number | null | undefined => {
    if (!scheduled.data) return scheduled.error ? null : undefined;
    const id = scheduledIdOf(item);
    return scheduled.data?.find((s) => s.id === id)?.draftId ?? null;
  };
  const groups = useMemo(() => groupActivity(withPending(data ?? [], pending.data ?? []), Date.now(), dateGroupLabel), [data, pending.data]);

  const decide = async (item: AgentActivity, approve: boolean) => {
    const id = scheduledIdOf(item);
    try {
      if (id === null) throw new Error("missing send id");
      await flint.approveSend(id, approve);
      toast.show({ message: approve ? "Approved. The mail will send." : "Denied. Nothing was sent, and the draft stays in Drafts." });
    } catch {
      toast.show({ message: "Couldn't update that send. Check Scheduled and try again.", level: "error" });
    }
    refetch();
    pending.refetch();
  };

  return (
    <div className={styles.view}>
      <PaneHeader title="Agent activity">
        <IconButton label="Agent settings" onClick={() => navStore.getState().openSettings("agents")}><Settings size={16} strokeWidth={1.6} /></IconButton>
      </PaneHeader>
      <div className={styles.scroll}>
        {!data && loading ? (
          <SkeletonRows count={6} density="compact" />
        ) : !data && error ? (
          <EmptyState
            title="Couldn't load agent activity."
            description={error.message}
            action={<Button size="sm" variant="secondary" onClick={refetch}>Try again</Button>}
            markSize={48}
          />
        ) : groups.length === 0 ? (
          <EmptyState title="No agent activity." description="Calls from the penfold command and other agents show up here." markSize={48} />
        ) : (
          <div className={styles.column}>
            {groups.map((g) => (
              <section key={g.label} className={styles.group}>
                <SectionLabel as="h2" className={styles.groupLabel}>{g.label}</SectionLabel>
                <ul>{foldReads(g.items).map((e) => <Entry key={e.kind === "call" ? e.item.id : `r${e.items[0]!.id}`} entry={e} draftOf={draftOf} onDecide={(it, ok) => void decide(it, ok)} />)}</ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
