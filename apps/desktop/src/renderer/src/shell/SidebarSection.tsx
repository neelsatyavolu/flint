import type { ReactNode } from "react";
import clsx from "clsx";
import styles from "./Sidebar.module.css";

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.section}>
      <div className={clsx("t-label", styles.sectionHead)}>
        <span>{title}</span>
        {action}
      </div>
      {children}
    </div>
  );
}
