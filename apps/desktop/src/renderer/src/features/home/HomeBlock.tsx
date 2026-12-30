import { useId, type ReactNode } from "react";
import { SectionLabel } from "../../ui";
import styles from "./HomeView.module.css";

/** A titled quiet list on Home, labelled by its h2. */
export function HomeBlock({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.block} aria-labelledby={id}>
      <div className={styles.blockHead}>
        <SectionLabel as="h2" id={id} className={styles.blockLabel}>{title}</SectionLabel>
      </div>
      <ul>{children}</ul>
    </section>
  );
}
