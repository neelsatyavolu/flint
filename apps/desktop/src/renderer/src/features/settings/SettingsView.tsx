import { useContext, useEffect, useRef, useState, Fragment, type JSX, type KeyboardEvent } from "react";
import {
  Bot, CalendarDays, Eye, FileText, Filter, Info, Inbox, Keyboard, KeyRound, type LucideIcon, Bell, Ban, Palette, PenLine, Plug, Search, SlidersHorizontal, Smartphone, Sparkles, UserRound, X,
} from "lucide-react";
import { useShortcut } from "../../lib/useShortcut";
import { IconButton, Input, Skeleton } from "../../ui";
import { AppContext } from "../../state/AppContext";
import { SECTIONS, SECTION_VIEWS, filterSections, parseSection, type SectionId } from "./sections";
import { SettingsProvider } from "./settingsStore";
import styles from "./settings.module.css";

const ICONS: Record<SectionId, LucideIcon> = {
  general: SlidersHorizontal, accounts: UserRound, calendars: CalendarDays, appearance: Palette, inbox: Inbox, signatures: PenLine, templates: FileText,
  rules: Filter, receipts: Eye, notifications: Bell, codes: KeyRound, devices: Smartphone, connectors: Plug, ai: Sparkles, agents: Bot, shortcuts: Keyboard, blocked: Ban, about: Info,
};

/**
 * Full view replacing list and reader. `section` deep-links ("rules", "ai/writing"); Esc and the close button call onClose.
 * onSectionRead clears the link once it is read, so the same link sent again (a second Sign in again) still lands.
 */
export function SettingsView(props: { section?: string; onClose: () => void; onSectionRead?: () => void }): JSX.Element {
  const [target, setTarget] = useState(() => parseSection(props.section));
  // Bumped for each link after the first, so the page remounts and acts on it again even when it is the same page.
  const [visit, setVisit] = useState(0);
  const lastSection = useRef(props.section);
  useEffect(() => {
    if (props.section !== undefined) {
      if (props.section !== lastSection.current) {
        setTarget(parseSection(props.section));
        setVisit((v) => v + 1);
      }
      props.onSectionRead?.();
    }
    lastSection.current = props.section;
  }, [props.section]);
  const [query, setQuery] = useState("");
  const shown = filterSections(SECTIONS, query);

  useShortcut("Escape", () => {
    // A dialog or menu handles its own Esc.
    if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return false;
    props.onClose();
  });

  // The app's Esc shortcut doesn't fire inside a field, so the filter handles it: clear first, then close. Enter opens the first match.
  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (query) setQuery("");
      else props.onClose();
    } else if (e.key === "Enter" && shown[0]) {
      e.preventDefault();
      setTarget({ id: shown[0].id });
    }
  };

  const initial = useContext(AppContext)?.settings;
  const View = SECTION_VIEWS[target.id];
  return (
    <div className={styles.root}>
      <nav className={styles.nav} aria-label="Settings sections">
        <div className={`${styles.navTop} drag`}>
          <span className="t-title">Settings</span>
          <IconButton label="Close settings" shortcut="Escape" size={28} className="no-drag" onClick={props.onClose}><X size={16} strokeWidth={1.5} /></IconButton>
        </div>
        <div className={styles.navFilter}>
          <Search size={14} strokeWidth={1.5} className={styles.navFilterIcon} aria-hidden />
          <Input
            type="search"
            className={styles.navFilterInput}
            value={query}
            placeholder="Filter"
            aria-label="Filter settings"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onFilterKey}
          />
        </div>
        <div className={styles.navList}>
          {shown.length === 0 ? <p className={`t-body ${styles.navEmpty}`}>No matching settings</p> : null}
          {shown.map((s, i) => {
            const Icon = ICONS[s.id];
            const on = s.id === target.id;
            return (
              <Fragment key={s.id}>
              {s.group !== shown[i - 1]?.group ? <div className={styles.navGroup}>{s.group}</div> : null}
              <button type="button" className={`${styles.navItem} ${on ? styles.navOn : ""}`} aria-current={on ? "page" : undefined} onClick={() => setTarget({ id: s.id })}>
                <Icon size={16} strokeWidth={1.5} aria-hidden />
                {s.label}
              </button>
              </Fragment>
            );
          })}
        </div>
      </nav>
      <main className={styles.scroll}>
        <div className={styles.column}>
          <SettingsProvider initial={initial} fallback={<Skeleton height={240} />}>
            <View key={`${target.id}:${target.page ?? ""}:${visit}`} page={target.page} />
          </SettingsProvider>
        </div>
      </main>
    </div>
  );
}
