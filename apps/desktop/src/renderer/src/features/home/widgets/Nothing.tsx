import type { JSX } from "react";
import { format } from "date-fns";
import clsx from "clsx";
import type { Scene } from "../scene";
import styles from "../HomeView.module.css";

/** Home with nothing to do: the photo, the time, one line and the next event. `onRest` opens the usual Home when it has something to list. */
export function Nothing({ greeting, now, next, scene, onRest }: { greeting: string; now: number; next: { text: string; onOpen: () => void } | null; scene: Scene | null; onRest: (() => void) | null }): JSX.Element {
  return (
    <div className={styles.nothing}>
      <div className={styles.nothingText}>
        <p className={styles.nothingWhen}>
          {format(now, "EEEE, MMMM d")}
          <span aria-hidden> · </span>
          <time dateTime={format(now, "HH:mm")}>{format(now, "h:mm a")}</time>
        </p>
        <h1 className={styles.nothingTitle}>{greeting}</h1>
        <p className={styles.nothingLine} role="status">Nothing needs you right now.</p>
        {next ? <button type="button" className={clsx(styles.nothingRest, styles.nothingNext)} onClick={next.onOpen}>{next.text}</button> : null}
      </div>
      <div className={clsx("t-label", styles.nothingFoot)}>
        <span className={styles.credit}>{scene ? `${scene.place}. Photo by ${scene.credit} on Unsplash` : null}</span>
        {onRest ? <button type="button" className={styles.nothingRest} onClick={onRest}>Pinned and recent</button> : null}
      </div>
    </div>
  );
}
