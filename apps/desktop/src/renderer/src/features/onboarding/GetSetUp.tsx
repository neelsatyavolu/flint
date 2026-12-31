import { useEffect, useRef, useState, type JSX } from "react";
import { AtSign, Bell, CalendarDays, Check, Laptop, Link, PanelTop, PenLine } from "lucide-react";
import type { Account, OnDeviceAiState, SyncStatus } from "@flint/core";
import { calendarCovers } from "@flint/core/types";
import { flint } from "../../lib/api";
import { getHost } from "../../lib/host";
import { useFlintQuery } from "../../lib/hooks";
import { useAppCore, useSidebar } from "../../state/AppContext";
import { Button, Kbd, SettingsRow, useToast } from "../../ui";
import { openMessage } from "../../shell/menuActions";
import { useCalendars } from "../settings/calendars/useCalendars";
import { useMacCalendars } from "../settings/calendars/useMacCalendars";
import { SelectRow, ToggleRow } from "../settings/fields";
import { SparkImportSheet } from "../settings/spark/SparkImportSheet";
import { errorText } from "../settings/useAccounts";
import { AddAccount } from "./AddAccount";
import { FirstRun } from "./FirstRun";
import styles from "./onboarding.module.css";

const AI_TEXT: Record<OnDeviceAiState, string> = {
  ready: "Summaries and suggested replies, made on this Mac. No mail leaves it.",
  off: "To use this Mac's AI, turn on Apple Intelligence in System Settings.",
  downloading: "macOS is still downloading Apple Intelligence. Turn this on later in Settings.",
  unsupported: "This Mac can't run it. You can connect ChatGPT or Grok in Settings.",
};
const KEYS = [["c", "Write"], ["e", "Archive"], ["/", "Search"], ["mod+k", "Everything else"]] as const;
const icon = { size: 18, strokeWidth: 1.5 } as const;

/** After the first account: its mail arriving, and the few choices worth making now. All of them are in Settings too. */
export function GetSetUp({ onDone }: { onDone: () => void }): JSX.Element {
  const { accounts, settings: s, updateSettings, refreshAccounts } = useAppCore();
  const toast = useToast();
  const ai = useFlintQuery((api) => api.aiStatus(), [], { mail: false });
  const mac = useMacCalendars();
  const { calendars, refetch: refetchCalendars } = useCalendars();
  const links = useMailLinks();
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [signatures, setSignatures] = useState(0);
  useEffect(() => {
    // Signatures are a bonus: without Spark, or when it can't be read, the row stays away.
    flint.findSparkSignatures().then((scan) => setSignatures(scan?.signatures.length ?? 0), () => undefined);
  }, []);
  // Penfold may already be the default mail app: an email link goes straight to its message, in the inbox.
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => getHost()?.onMenu((action, arg) => {
    if (action !== "mailto") return;
    openMessage(arg);
    done.current();
  }), []);

  const attempt = async (work: () => Promise<unknown>, failure: string) => {
    try {
      await work();
    } catch (err) {
      toast.show({ message: errorText(err, failure), level: "error" });
    }
  };
  const setAi = (on: boolean) => attempt(async () => {
    await flint.aiUseOnDevice(on);
    ai.refetch();
  }, "Couldn't change the AI. Try again.");
  const google = calendars && accounts.find((a) => a.authKind === "oauth_google" && !a.sendOnly && !calendarCovers(a, calendars));

  return (
    <FirstRun page="set-up">
      <header>
        <h1 className="t-display">You're in</h1>
        <Arriving accounts={accounts} />
      </header>

      <SettingsRow icon={<AtSign {...icon} />} title="Another account" description={accounts.length > 1 ? accounts.map((a) => a.email).join(", ") : "Work, school or an old address, all in one inbox."}>
        <Button variant="ghost" onClick={() => setAdding(true)}>Add</Button>
      </SettingsRow>
      {ai.data ? <ToggleRow icon={<Laptop {...icon} />} title="AI on this Mac" description={AI_TEXT[ai.data.onDevice]} checked={ai.data.provider === "apple"} disabled={ai.data.onDevice !== "ready"} onChange={(on) => void setAi(on)} /> : null}
      {google ? (
        <SettingsRow icon={<CalendarDays {...icon} />} title="Google Calendar" description={`See events for ${google.email} and answer invitations.`}>
          <Button variant="ghost" onClick={() => void attempt(async () => { await flint.addGoogleCalendarAccount({ loginHint: google.email }); refetchCalendars(); }, "Google sign-in didn't finish. Try again.")}>Connect</Button>
        </SettingsRow>
      ) : null}
      {mac.available ? <ToggleRow icon={<CalendarDays {...icon} />} title="This Mac's calendars" description={mac.blocked ? "macOS is blocking this. Turn on Penfold in System Settings, Privacy & Security, Calendars." : "Events and reminders from Apple Calendar."} checked={s.calendar.macCalendars && !mac.blocked} disabled={mac.blocked} onChange={(on) => void (on ? mac.turnOn() : updateSettings({ calendar: { macCalendars: false } }))} /> : null}
      <ToggleRow icon={<PanelTop {...icon} />} title="Calendar in the menu bar" description="Your day and the next meeting, from any app." checked={s.calendar.menuBar} onChange={(menuBar) => void updateSettings({ calendar: { menuBar } })} />
      <SelectRow icon={<Bell {...icon} />} title="Notify me about" value={s.notifications.enabled ? s.notifications.scope : "none"} choices={[{ value: "all", label: "All new mail" }, { value: "people", label: "People only" }, { value: "none", label: "Nothing" }]} onChange={(scope) => void updateSettings({ notifications: { enabled: scope !== "none", scope } })} />
      {links.taken === null ? null : (
        <SettingsRow icon={<Link {...icon} />} title="Default mail app" description="Email links on this Mac open in Penfold.">
          {links.taken ? <span className={styles.done}><Check size={16} strokeWidth={1.75} aria-hidden />Done</span> : <Button variant="ghost" onClick={() => void attempt(links.take, "macOS didn't change it. Try again.")}>Make default</Button>}
        </SettingsRow>
      )}
      {signatures > 0 ? (
        <SettingsRow icon={<PenLine {...icon} />} title="Signatures from Spark" description={`${signatures} found on this Mac.`}>
          <Button variant="ghost" onClick={() => setImporting(true)}>Import</Button>
        </SettingsRow>
      ) : null}

      <footer className={styles.finish}>
        <div className={styles.keys} aria-label="Keys to know">{KEYS.map(([combo, what]) => <span key={combo}><Kbd combo={combo} />{what}</span>)}</div>
        <Button variant="primary" onClick={onDone}>Open inbox</Button>
      </footer>

      {adding ? <AddAccount onCancel={() => setAdding(false)} onDone={(a) => { setAdding(false); refreshAccounts(); toast.show({ message: `${a.email} added` }); }} /> : null}
      <SparkImportSheet open={importing} onClose={() => setImporting(false)} onImported={() => { setImporting(false); setSignatures(0); }} />
    </FirstRun>
  );
}

/** What is happening to the mail right now. An account that has not reported yet counts as arriving. */
function Arriving({ accounts }: { accounts: Account[] }): JSX.Element {
  const status = new Map((useSidebar()?.accounts ?? []).map((a) => [a.account.id, a.sync]));
  const all = accounts.filter((a) => !a.sendOnly).map((a) => ({ email: a.email, sync: status.get(a.id) }));
  const failed = all.find(({ sync }) => sync?.state === "error" || sync?.state === "auth_error" || sync?.state === "offline");
  const busy = all.find(({ sync }) => !isHere(sync));
  if (failed) return <p className={styles.arriving} role="status">Penfold can't reach {failed.email} right now. It keeps trying, and you can go on.</p>;
  if (!busy) return <p className={styles.arriving} role="status">Your recent mail is here. A few things you may want to turn on:</p>;
  const p = busy.sync?.progress;
  return (
    <div className={styles.arriving}>
      <span role="status">Your mail from {busy.email} is on its way. You don't have to wait for it.</span>
      <progress aria-label="Mail downloaded" {...(p && p.total > 0 ? { value: p.done, max: p.total } : { value: 0 })} />
    </div>
  );
}

const isHere = (sync: SyncStatus | undefined): boolean => sync?.state === "idle" && sync.lastSyncAt !== undefined;

/** Whether Penfold opens this Mac's email links. macOS may ask first, so it is read again when Penfold is back in front. */
function useMailLinks() {
  const [taken, setTaken] = useState<boolean | null>(null);
  useEffect(() => {
    const read = () => void getHost()?.mailLinks?.taken().then(setTaken, () => undefined);
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  const take = async () => {
    const host = getHost()?.mailLinks;
    await host?.take();
    setTaken((await host?.taken()) ?? null);
  };
  return { taken, take };
}
