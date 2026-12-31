import { useRef, type JSX } from "react";
import { Check, SpellCheck } from "lucide-react";
import clsx from "clsx";
import { Reveal, useTick } from "../../lib/motion";
import { Button } from "../../ui/Button";
import { NotConnected } from "../ai/NotConnected";
import type { ProofreadControls, ProofView } from "./useProofread";
import styles from "./ProofBar.module.css";

function Count({ count }: { count: number }): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  useTick(ref, count);
  return <><span ref={ref} className={styles.count}>{count}</span> {count === 1 ? "fix" : "fixes"}</>;
}

function Says({ view }: { view: ProofView }): JSX.Element | null {
  switch (view.phase) {
    case "idle": return null;
    case "reading": return <span className={styles.reading}>Reading it over</span>;
    case "clean": return <>Nothing to fix.</>;
    case "note": return <>{view.text}</>;
    case "error": return view.notConnected ? <NotConnected compact /> : <span className={styles.error}>{view.text}</span>;
    case "fixing":
    case "done":
      return view.at ? (
        <span key={view.at.id} className={styles.compare}>
          {view.at.was.trim() ? <s>{view.at.was}</s> : <span className={styles.hint}>Added</span>}
          <span>{view.at.now}</span>
        </span>
      ) : <span><Count count={view.count} />{view.phase === "done" ? <span className={styles.hint}>Click one to compare</span> : null}</span>;
  }
}

/** One line above the composer's tools: what the proofread is doing, then what it changed and the way back. */
export function ProofBar({ proof }: { proof: ProofreadControls }): JSX.Element {
  // The last thing it said stays while the bar folds away.
  const last = useRef<ProofView>(proof.view);
  if (proof.view.phase !== "idle") last.current = proof.view;
  const view = last.current;
  const settled = view.phase === "done" || view.phase === "clean";
  const at = view.phase === "done" ? view.at : null;
  return (
    <Reveal open={proof.view.phase !== "idle"}>
      <div className={styles.bar} role="group" aria-label="Proofread">
        <span className={clsx(styles.icon, settled && styles.settled)} key={settled ? "check" : "read"} aria-hidden>{settled ? <Check size={16} strokeWidth={2} /> : <SpellCheck size={16} strokeWidth={1.6} />}</span>
        <div className={styles.text} role="status" aria-live="polite"><Says view={view} /></div>
        {view.phase === "reading" ? <Button size="sm" variant="ghost" onClick={proof.close}>Stop</Button> : null}
        {view.phase === "error" ? (
          <>
            {view.notConnected ? null : <Button size="sm" variant="ghost" onClick={proof.start}>Try again</Button>}
            <Button size="sm" variant="ghost" onClick={proof.close}>Close</Button>
          </>
        ) : null}
        {view.phase === "done" ? (
          <>
            {at ? <Button size="sm" variant="ghost" onClick={() => proof.putBack(at)}>Put back</Button> : <Button size="sm" variant="ghost" onClick={proof.undoAll}>Undo all</Button>}
            <Button size="sm" variant="secondary" onClick={proof.close}>Keep</Button>
          </>
        ) : null}
      </div>
    </Reveal>
  );
}
