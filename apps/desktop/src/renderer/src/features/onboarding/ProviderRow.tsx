import { ChevronRight } from "lucide-react";
import { ProviderMark, type MarkId } from "./ProviderMark";
import styles from "./onboarding.module.css";

/** One choice in a provider list: logo, name, an optional note, arrow. Wrap a list of them in ProviderList. */
export function ProviderRow({ mark, label, note, onClick }: { mark: MarkId; label: string; note?: string; onClick: () => void }) {
  return (
    <button type="button" className={styles.choice} onClick={onClick}>
      <ProviderMark id={mark} />
      <span className={styles.choiceText}>
        <span className={styles.choiceTitle}>{label}</span>
        {note ? <span className={styles.choiceNote}>{note}</span> : null}
      </span>
      <ChevronRight size={16} strokeWidth={1.5} className={styles.choiceGo} aria-hidden />
    </button>
  );
}

export function ProviderList({ tiles, children }: { tiles?: boolean; children: React.ReactNode }) {
  return <div className={tiles ? styles.tiles : styles.choices}>{children}</div>;
}
