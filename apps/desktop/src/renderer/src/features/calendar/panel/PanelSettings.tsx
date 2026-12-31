import { ArrowLeft } from "lucide-react";
import { flint } from "../../../lib/api";
import { IconButton, Skeleton } from "../../../ui";
import { CalendarPrefs } from "../../settings/calendars/CalendarPrefs";
import { SettingsProvider } from "../../settings/settingsStore";
import styles from "./PanelSettings.module.css";

/** The calendar's settings, without leaving the menu bar. */
export function PanelSettings({ onBack, onFlint }: { onBack: () => void; onFlint: () => void }) {
  return (
    <div className={styles.settings}>
      <header className={styles.head}><IconButton label="Back" onClick={onBack}><ArrowLeft size={15} strokeWidth={1.5} /></IconButton><h1>Settings</h1></header>
      <div className={styles.scroll}>
        <SettingsProvider fallback={<Skeleton height={240} />}>
          <CalendarPrefs inPanel />
        </SettingsProvider>
        <div className={styles.foot}>
          <button type="button" onClick={onFlint}>Accounts and more in Penfold</button>
          <button type="button" onClick={() => void flint.updateSettings({ calendar: { menuBar: false } })}>Remove from the menu bar</button>
        </div>
      </div>
    </div>
  );
}
