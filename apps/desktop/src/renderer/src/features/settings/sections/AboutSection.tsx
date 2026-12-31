import { Download, HardDrive, Scale } from "lucide-react";
import { FlintMark, SettingsRow } from "../../../ui";
import { SectionPage, SelectRow } from "../fields";
import { useSettingsStore } from "../settingsStore";
import styles from "../settings.module.css";

const UPDATE_COPY = {
  restart: "Penfold checks every hour and on wake. When a new version finishes downloading, Penfold saves your drafts, quits and reopens on the new version right away, even while you're using it.",
  auto: "Penfold downloads new versions in the background and installs them the next time you quit. A card at the bottom right shows the download and lets you restart sooner.",
  ask: "Penfold downloads new versions in the background, then asks before restarting. Close the card and it installs when you quit.",
  manual: "Penfold only looks for a new version when you choose Penfold > Check for Updates.",
} as const;

/** Keep in step with apps/desktop/package.json. */
export const APP_VERSION = "1.5.1";

export function AboutSection() {
  const { settings, save } = useSettingsStore();
  const mode = settings.updates.mode;
  return (
    <SectionPage title="About">
      <div className={styles.inline} style={{ padding: "var(--s-5) 0" }}>
        <FlintMark size={40} spark />
        <div>
          <div className="t-title">Penfold</div>
          <div className={`${styles.mono} ${styles.muted}`}>Version {APP_VERSION}</div>
        </div>
      </div>
      <SelectRow
        icon={<Download size={18} strokeWidth={1.5} />}
        title="Updates"
        description={UPDATE_COPY[mode]}
        value={mode}
        choices={[
          { value: "restart", label: "Restart into new versions right away" },
          { value: "auto", label: "Install when I quit" },
          { value: "ask", label: "Ask before restarting" },
          { value: "manual", label: "Only when I check" },
        ]}
        onChange={(v) => void save({ updates: { mode: v } })}
      />
      <SettingsRow icon={<HardDrive size={18} strokeWidth={1.5} />} title="Your mail stays on this computer" description="Penfold talks to your mail and calendar providers, and to an AI provider only if you connect one." />
      <SettingsRow icon={<Scale size={18} strokeWidth={1.5} />} title="Free and open source" description="No account, no tracking of you. MIT license, source at github.com/neelsatyavolu/penfold." />
    </SectionPage>
  );
}
