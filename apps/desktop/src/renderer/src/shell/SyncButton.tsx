import { RefreshCw, TriangleAlert } from "lucide-react";
import clsx from "clsx";
import { flint } from "../lib/api";
import { Button, IconButton, Popover, useToast } from "../ui";
import { type SyncSummary } from "../state/sidebarModel";
import { useSignInAgain } from "./AuthBanner";
import styles from "./Sidebar.module.css";

/** Sync button. Spins while any account syncs; with problems it opens a short list of what failed. */
export function SyncButton({ sync: state }: { sync: SyncSummary }) {
  const signInAgain = useSignInAgain();
  const toast = useToast();
  const sync = (accountId?: string) => void flint.syncNow(accountId).catch(() => toast.show({ message: "Couldn't check for mail. Try again.", level: "error" }));
  const icon = state.problems.length ? <TriangleAlert size={16} strokeWidth={1.5} color="var(--warn)" /> : <RefreshCw size={16} strokeWidth={1.5} className={clsx(state.syncing && styles.spin)} />;
  const button = (
    <IconButton label={state.problems.length ? "Sync problems" : state.syncing ? "Syncing" : "Sync now"} className="no-drag" onClick={state.problems.length ? undefined : () => sync()}>
      {icon}
    </IconButton>
  );
  if (state.problems.length === 0) return button;
  return (
    <Popover trigger={button} placement="bottom-start" label="Sync problems">
      {(close) => (
        <div className={styles.problems}>
          {state.problems.map((p) => (
            <div key={p.accountId} className={styles.problem}>
              <div className={styles.problemText}>
                <span className="t-strong">{p.email}</span>
                <span className={styles.problemMsg}>{p.message}</span>
              </div>
              {p.needsSignIn ? (
                <Button size="sm" variant="ghost" onClick={() => { signInAgain(p.accountId); close(); }}>Sign in again</Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => { sync(p.accountId); close(); }}>Retry</Button>
              )}
            </div>
          ))}
        </div>
      )}
    </Popover>
  );
}
