import { useState } from "react";
import type { Account } from "@flint/core";
import { flint } from "../../lib/api";
import { Button } from "../../ui";
import styles from "./onboarding.module.css";

/** Outlook.com, Hotmail and Microsoft 365, signed in through the browser. */
export function MicrosoftStep({ onDone }: { onDone: (a: Account) => void }) {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = async () => {
    setError(null);
    setWaiting(true);
    try {
      onDone(await flint.addMicrosoftAccount({ sendOnly: false }));
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Microsoft sign-in didn't finish. Try again.");
      setWaiting(false);
    }
  };

  return (
    <div className={styles.step}>
      <p className={styles.hint}>Works with Outlook.com, Hotmail, and most work and school accounts. Penfold opens your browser so you can sign in with Microsoft, and never sees your password.</p>
      {waiting ? (
        <div className={styles.wait} role="status"><span className={styles.pulse} aria-hidden /><span>Waiting for Microsoft…</span></div>
      ) : (
        <Button variant="primary" className={styles.wide} onClick={() => void signIn()}>Sign in with Microsoft</Button>
      )}
      {error ? <div role="alert" className={styles.errorWell}><p>{error}</p></div> : null}
    </div>
  );
}
