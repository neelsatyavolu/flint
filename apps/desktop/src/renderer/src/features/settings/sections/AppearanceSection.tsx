import { useEffect, useState } from "react";
import { Columns2, Palette, UserRound, AlignLeft, Rows3, Brush, Image, Moon, Newspaper, Type } from "lucide-react";
import { applyTextSize, readTextSize, TEXT_SIZES, type TextSize } from "../../../lib/host";
import { useAccounts, useUpdateAccount } from "../useAccounts";
import { Avatar, Button, SectionLabel, SegmentedControl, SettingsRow } from "../../../ui";
import { ColorSwatches } from "../ColorSwatches";
import { SectionPage, SelectRow, ToggleRow } from "../fields";
import { useSettingsStore } from "../settingsStore";
import styles from "../settings.module.css";

/** Window event fired when View > Zoom changes the text size, so an open Settings page follows it. */
export const TEXT_SIZE_EVENT = "flint:text-size";

/**
 * View > Zoom In (1), Zoom Out (-1) and Actual Size (0). Steps through the Text size choices and saves the result,
 * so the menu and the setting are one zoom and it survives a restart.
 */
export function stepTextSize(step: -1 | 0 | 1): void {
  const i = TEXT_SIZES.findIndex((t) => t.value === readTextSize());
  const next = step === 0 ? "default" : TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, i + step))]!.value;
  applyTextSize(next, true);
  window.dispatchEvent(new Event(TEXT_SIZE_EVENT));
}

export function AppearanceSection() {
  const { settings: s, save } = useSettingsStore();
  const { accounts, refetch: refetchAccounts } = useAccounts();
  const updateAccount = useUpdateAccount();
  const [textSize, setTextSize] = useState<TextSize>(readTextSize);
  useEffect(() => {
    const follow = () => setTextSize(readTextSize());
    window.addEventListener(TEXT_SIZE_EVENT, follow);
    return () => window.removeEventListener(TEXT_SIZE_EVENT, follow);
  }, []);
  const a = s.appearance;
  return (
    <SectionPage title="Appearance">
      <SelectRow
        icon={<Palette size={18} strokeWidth={1.5} />}
        title="Theme"
        value={a.theme}
        choices={[{ value: "system", label: "As in system" }, { value: "dark", label: "Dark" }, { value: "light", label: "Light" }]}
        onChange={(v) => void save({ appearance: { theme: v } })}
      />
      <SettingsRow icon={<Type size={18} strokeWidth={1.5} />} title="Text size" description="Scales the whole window.">
        <SegmentedControl
          label="Text size"
          value={textSize}
          options={TEXT_SIZES.map((t) => ({ value: t.value, label: t.label }))}
          onChange={(v) => {
            applyTextSize(v, true);
            setTextSize(v);
          }}
        />
      </SettingsRow>
      <SelectRow
        icon={<Columns2 size={18} strokeWidth={1.5} />}
        title="Layout"
        description="Read beside the list, or open mail over it."
        value={a.layout}
        choices={[{ value: "split", label: "Split view" }, { value: "full", label: "Full screen" }]}
        onChange={(v) => void save({ appearance: { layout: v } })}
      />
      <ToggleRow
        icon={<Newspaper size={18} strokeWidth={1.5} />}
        title="Clean view"
        description="Show formatted mail as plain text, pictures and buttons in Penfold's own style. Mail that only works as designed keeps its look."
        checked={a.cleanMail}
        onChange={(v) => void save({ appearance: { cleanMail: v } })}
      />
      {a.cleanMail && a.originalSenders.length > 0 ? (
        <SettingsRow title="Senders shown as sent" description={`${a.originalSenders.length} ${a.originalSenders.length === 1 ? "sender keeps" : "senders keep"} the original design.`}>
          <Button size="sm" onClick={() => void save({ appearance: { originalSenders: [] } })}>Reset</Button>
        </SettingsRow>
      ) : null}
      <SelectRow
        icon={<Moon size={18} strokeWidth={1.5} />}
        title="Email in dark mode"
        description="For mail shown in its original design: recolor it to suit the dark theme, or keep its white page."
        value={a.emailAppearance}
        choices={[{ value: "match", label: "Match the theme" }, { value: "light", label: "Always original" }]}
        onChange={(v) => void save({ appearance: { emailAppearance: v } })}
      />
      <div className={styles.group}>
        <SectionLabel className={styles.groupLabel}>Mail list</SectionLabel>
        <SelectRow
          icon={<Rows3 size={18} strokeWidth={1.5} />}
          title="Mail list view"
          value={a.density}
          choices={[{ value: "comfortable", label: "Comfortable" }, { value: "compact", label: "Compact" }]}
          onChange={(v) => void save({ appearance: { density: v } })}
        />
        <SelectRow
          icon={<AlignLeft size={18} strokeWidth={1.5} />}
          title="Message preview"
          value={a.previewLines}
          choices={[{ value: 0, label: "Hidden" }, { value: 1, label: "After the subject" }, { value: 2, label: "On its own line" }]}
          onChange={(v) => void save({ appearance: { previewLines: v } })}
        />
        <SelectRow
          icon={<UserRound size={18} strokeWidth={1.5} />}
          title="Show avatars"
          value={a.avatars}
          choices={[{ value: "everywhere", label: "Everywhere" }, { value: "list", label: "In the list only" }, { value: "off", label: "Off" }]}
          onChange={(v) => void save({ appearance: { avatars: v } })}
        />
        <ToggleRow
          icon={<Image size={18} strokeWidth={1.5} />}
          title="Sender photos"
          description="Looks up each sender on gravatar.com, which gets your IP address and a SHA-256 hash of theirs that it can match to an address it knows. Kept here for 7 days."
          checked={a.senderPhotos}
          onChange={(v) => void save({ appearance: { senderPhotos: v } })}
        />
        <ToggleRow
          icon={<Brush size={18} strokeWidth={1.5} />}
          title="Color coding for accounts"
          description="Mark each account's mail with its color in unified lists."
          checked={a.accountColors}
          onChange={(v) => void save({ appearance: { accountColors: v } })}
        />
      </div>
      {a.accountColors && accounts && accounts.length > 0 ? (
        <div className={styles.group}>
          <SectionLabel className={styles.groupLabel}>Account colors</SectionLabel>
          {accounts.map((acc) => (
            <SettingsRow key={acc.id} icon={<Avatar address={acc.email} name={acc.name} accountId={acc.id} size={24} />} title={acc.email} description={acc.name}>
              <ColorSwatches
                value={acc.color}
                label={`Color for ${acc.email}`}
                onChange={(c) => void updateAccount(acc.id, { color: c }).then((ok) => ok && refetchAccounts())}
              />
            </SettingsRow>
          ))}
        </div>
      ) : null}
    </SectionPage>
  );
}
