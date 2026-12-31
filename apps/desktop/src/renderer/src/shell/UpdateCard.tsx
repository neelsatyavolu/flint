import { useEffect, useState, type ReactNode } from "react";
import clsx from "clsx";
import { X } from "lucide-react";
import type { UpdateSnapshot } from "../../../preload/update-status";
import { getHost, openExternal } from "../lib/host";
import { leaveRef } from "../lib/motion";
import { useToast } from "../ui/Toast";
import { Button, FlintMark, IconButton } from "../ui";
import styles from "./UpdateCard.module.css";

const RELEASES = "https://github.com/neelsatyavolu/penfold/releases/tag/v";
const CURRENT_MS = 5000;
const MB = 1_000_000;

const megabytes = (done: number, total: number): string => `${Math.floor(done / MB)} of ${Math.ceil(total / MB)} MB`;

/** What the card is about: closing it hides this, and a new phase, version or check brings it back. */
const topic = (s: UpdateSnapshot): string => `${s.phase}:${"version" in s ? s.version : ""}:${s.asked}`;

/** One card in the corner for a new version of Penfold: checking, downloading with progress, then ready to restart. */
export function UpdateCard() {
  const [status, setStatus] = useState<UpdateSnapshot | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const toast = useToast();
  useEffect(() => {
    const updates = getHost()?.updates;
    if (!updates) return;
    let pushed = false;
    const off = updates.onChange((s) => {
      pushed = true;
      setStatus(s);
    });
    // A window opened mid-download picks up where it is, unless something newer arrived first.
    updates.status().then((s) => { if (!pushed) setStatus(s); }).catch(() => undefined);
    return off;
  }, []);

  const key = status ? topic(status) : null;
  useEffect(() => {
    if (status?.phase !== "current") return;
    const t = setTimeout(() => setClosed(key), CURRENT_MS);
    return () => clearTimeout(t);
  }, [status?.phase, key]);

  if (!status || status.phase === "idle" || key === closed) return null;
  const close = () => setClosed(key);
  const updates = getHost()?.updates;
  const restart = () => {
    setRestarting(true);
    void updates?.install().catch(() => {
      setRestarting(false);
      toast.show({ message: "Couldn't restart Penfold. Quit it to update.", level: "error" });
    });
  };

  switch (status.phase) {
    case "checking":
      return <Card title="Checking for updates" onClose={close}><Bar percent={null} label="Checking for updates" /></Card>;
    case "current":
      return <Card title="You're up to date" detail={`Penfold ${status.version} is the newest version.`} onClose={close} />;
    case "downloading": {
      const { percent, transferred, total } = status;
      const done = percent !== null && percent >= 100;
      return (
        <Card
          title={`Downloading Penfold ${status.version}`}
          detail={done ? "Getting it ready…" : percent === null ? "Starting…" : megabytes(transferred, total)}
          aside={percent !== null && !done ? `${Math.floor(percent)}%` : undefined}
          onClose={close}
        >
          <Bar percent={done ? null : percent} label={`Downloading Penfold ${status.version}`} />
        </Card>
      );
    }
    case "ready":
      return (
        <Card title={`Penfold ${status.version} is ready`} detail="Restart to update, or it installs the next time you quit." onClose={close}>
          <div className={styles.actions}>
            <Button size="sm" variant="ghost" onClick={() => openExternal(`${RELEASES}${status.version}`)}>What's new</Button>
            <Button size="sm" variant="primary" disabled={restarting} onClick={restart}>{restarting ? "Restarting…" : "Restart now"}</Button>
          </div>
        </Card>
      );
    case "installing":
      return <Card title={`Updating to Penfold ${status.version}`} detail="Saving your drafts and restarting…"><Bar percent={null} label="Installing" /></Card>;
    case "error":
      return (
        <Card title="Couldn't update Penfold" detail={status.message} onClose={close}>
          <div className={styles.actions}><Button size="sm" variant="ghost" onClick={() => void updates?.check().catch(() => undefined)}>Try again</Button></div>
        </Card>
      );
  }
}

function Card({ title, detail, aside, onClose, children }: { title: string; detail?: string; aside?: string; onClose?: () => void; children?: ReactNode }) {
  return (
    <section ref={leaveRef("toast")} className={styles.card} aria-label="Penfold update">
      <span className={styles.mark} aria-hidden><FlintMark size={22} spark /></span>
      <div className={styles.body}>
        {/* Only the title is announced: the figures below change every second. */}
        <div className={clsx("t-ui", styles.title)} role="status">{title}</div>
        {detail ? <div className={clsx("t-label", styles.detail)}><span>{detail}</span>{aside ? <span>{aside}</span> : null}</div> : null}
        {children}
      </div>
      {onClose ? <IconButton label="Dismiss" size={24} className={styles.close} onClick={onClose}><X size={14} strokeWidth={1.5} /></IconButton> : null}
    </section>
  );
}

/** Null draws a bar on the move: work with no known end. */
function Bar({ percent, label }: { percent: number | null; label: string }) {
  return (
    <div className={styles.track} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} {...(percent === null ? {} : { "aria-valuenow": Math.floor(percent) })}>
      <span className={clsx(styles.fill, percent === null && styles.busy)} style={percent === null ? undefined : { transform: `scaleX(${percent / 100})` }} />
    </div>
  );
}
