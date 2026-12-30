import { ArrowLeft } from "lucide-react";
import type { CalendarInfo } from "@flint/core";
import { flint } from "../../../lib/api";
import { IconButton, SectionLabel, Skeleton } from "../../../ui";
import { CalendarPrefs } from "../../settings/calendars/CalendarPrefs";
import { SettingsProvider } from "../../settings/settingsStore";
import base from "../../settings/settings.module.css";
import { CalendarList } from "../CalendarList";
import { setCalendar } from "../calendarStore";
import styles from "./PanelSettings.module.css";

/** The calendar's settings, without leaving the menu bar. */
export function PanelSettings({ calendars, onBack, onFlint }: { calendars: CalendarInfo[]; onBack: () => void; onFlint: () => void }) {
  return (
    <div className={styles.settings}>
      <header className={styles.head}><IconButton label="Back" onClick={onBack}><ArrowLeft size={15} strokeWidth={1.5} /></IconButton><h1>Settings</h1></header>
      <div className={styles.scroll}>
        <SettingsProvider fallback={<Skeleton height={240} />}>
          <CalendarPrefs inPanel lists={<div className={base.group}><SectionLabel className={base.groupLabel}>Calendars</SectionLabel><div className={styles.lists}><CalendarList calendars={calendars} onChange={(id, patch) => void setCalendar(id, patch)} /></div></div>} />
        </SettingsProvider>
        <div className={styles.foot}>
          <button type="button" onClick={onFlint}>Accounts and more in Flint</button>
          <button type="button" onClick={() => void flint.updateSettings({ calendar: { menuBar: false } })}>Remove from the menu bar</button>
        </div>
      </div>
    </div>
  );
}
