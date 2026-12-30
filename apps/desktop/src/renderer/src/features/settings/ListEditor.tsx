import type { ReactNode } from "react";
import styles from "./settings.module.css";

/** List at the left, editor for the selected item (or a new one) at the right. */
export function ListEditor<T extends { id: number }>({ items, selectedId, onSelect, render, empty, children }: {
  items: T[];
  selectedId: number | "new" | null;
  onSelect: (id: number) => void;
  render: (item: T) => { title: ReactNode; sub?: ReactNode };
  empty: string;
  children: ReactNode;
}) {
  if (items.length === 0 && selectedId === null) return <p className={styles.empty}>{empty}</p>;
  return (
    <div className={styles.split}>
      <div>
        <div className={styles.list} role="list">
          {items.map((it) => {
            const r = render(it);
            return (
              <button key={it.id} type="button" role="listitem" aria-current={selectedId === it.id} className={`${styles.listItem} ${selectedId === it.id ? styles.listOn : ""}`} onClick={() => onSelect(it.id)}>
                <span className={styles.rowTitle}>{r.title}</span>
                {r.sub ? <span className={`${styles.rowSub} ${styles.mono}`} style={{ maxWidth: "100%", whiteSpace: "normal", overflowWrap: "anywhere" }}>{r.sub}</span> : null}
              </button>
            );
          })}
        </div>
      </div>
      <div style={{ minWidth: 0 }}>{children}</div>
    </div>
  );
}
