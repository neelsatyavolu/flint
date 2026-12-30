import { useId, type ReactNode } from "react";
import { SectionLabel } from "../../ui";
import { useUnfold } from "../../lib/motion/useUnfold";
import styles from "./HomeView.module.css";

/** Blocks that turn up later than this after Home opened unfold; the first ones are simply there. */
const LATE_MS = 200;
let openedAt = 0;
export const homeOpened = (): void => { openedAt = performance.now(); };

/** A titled quiet list on Home, labelled by its h2. */
export function HomeBlock({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  const ref = useUnfold<HTMLElement>(performance.now() - openedAt > LATE_MS);
  return (
    <section ref={ref} className={styles.block} aria-labelledby={id}>
      <div className={styles.blockHead}>
        <SectionLabel as="h2" id={id} className={styles.blockLabel}>{title}</SectionLabel>
      </div>
      <ul>{children}</ul>
    </section>
  );
}
