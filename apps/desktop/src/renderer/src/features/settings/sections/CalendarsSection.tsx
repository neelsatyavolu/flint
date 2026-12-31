import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, Plus } from "lucide-react";
import { calendarCovers, type CalendarAccount } from "@flint/core/types";
import { flint } from "../../../lib/api";
import { Button, Dialog, useToast } from "../../../ui";
import { ProviderList, ProviderRow } from "../../onboarding/ProviderRow";
import { SectionPage } from "../fields";
import { errorText, useAccounts } from "../useAccounts";
import { AddCalendarDialog } from "../calendars/AddCalendarDialog";
import { CalendarPrefs } from "../calendars/CalendarPrefs";
import { CalendarDetail } from "../calendars/CalendarDetail";
import { KIND_LABEL, type CalendarKind } from "../calendars/calendarForm";
import { useCalendars } from "../calendars/useCalendars";
import styles from "../settings.module.css";

const KINDS: CalendarKind[] = ["google", "icloud", "fastmail", "other"];

/** The deep-link page under Calendars: an email address opens the chooser with that address filled in. */
export function calendarPage(page: string | undefined): string | null {
  return page && page.includes("@") ? page : null;
}

function statusOf(c: CalendarAccount): { text: string; tone: "ok" | "warn" | "err" } {
  if (c.status === "needs-signin") return { text: "Sign-in expired", tone: "err" };
  if (c.status === "error") return { text: c.statusMessage ?? "Can't reach the calendar", tone: "err" };
  return { text: c.kind === "caldav" && c.scheduling === false ? "Connected, answers also sent by email" : "Connected", tone: "ok" };
}

export function CalendarsSection({ page }: { page?: string }) {
  const toast = useToast();
  const { calendars, loading, refetch } = useCalendars();
  const { accounts } = useAccounts();
  const [open, setOpen] = useState<string | null>(null);
  // Open while not null; holds the address a calendar is wanted for, or "".
  const [choosing, setChoosing] = useState<string | null>(null);
  const [kind, setKind] = useState<CalendarKind | null>(null);
  const [address, setAddress] = useState<string | undefined>(undefined);
  const linked = useRef(false);

  // "calendars/<address>" (from an invitation): offer the ways to add a calendar for that address, once.
  useEffect(() => {
    const target = calendarPage(page);
    if (linked.current || !target) return;
    linked.current = true;
    setChoosing(target);
  }, [page]);

  const list = calendars ?? [];
  const uncovered = (accounts ?? []).filter((a) => a.enabled && !a.sendOnly && !calendarCovers(a, list));

  const start = (k: CalendarKind, addr?: string) => { setChoosing(null); setAddress(addr); setKind(k); };
  const guard = async (fn: () => Promise<unknown>, fallback: string) => {
    try {
      await fn();
      refetch();
    } catch (err) {
      toast.show({ message: errorText(err, fallback), level: "error" });
    }
  };

  return (
    <SectionPage
      title="Calendars"
      description="What the Calendar shows, and where Penfold answers invitations."
      actions={<Button variant="primary" icon={<Plus size={14} strokeWidth={1.5} />} onClick={() => setChoosing("")}>Add calendar</Button>}
    >
      <div className={styles.listTop}>
        {list.map((c) => {
          const isOpen = open === c.id;
          const status = statusOf(c);
          return (
            <div key={c.id} className={styles.hair}>
              <div className={`${styles.row} ${styles.rowBare}`}>
                <button type="button" className={`${styles.rowGrow} ${styles.bareBtn} ${styles.disclosure}`} aria-expanded={isOpen} aria-label={`${c.name}, ${isOpen ? "hide" : "show"} details`} onClick={() => setOpen(isOpen ? null : c.id)}>
                  <CalendarDays size={18} strokeWidth={1.5} color="var(--fg-2)" aria-hidden />
                  <span className={styles.rowGrow}>
                    <span className={`${styles.rowTitle} ${styles.block}`}>{c.name}</span>
                    <span className={`${styles.mono} ${styles.muted} ${styles.block}`}>{c.kind === "google" ? "Google" : c.preset === "icloud" ? "iCloud" : c.preset === "fastmail" ? "Fastmail" : "CalDAV"} · {c.addresses.join(", ")}</span>
                    {status.tone === "ok" && status.text === "Connected" ? null : <span className={`${styles.mono} ${status.tone === "ok" ? styles.muted : styles[status.tone]} ${styles.block}`}>{status.text}</span>}
                  </span>
                  <ChevronDown size={16} strokeWidth={1.5} className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ""}`} aria-hidden />
                </button>
              </div>
              {isOpen ? (
                <CalendarDetail
                  calendar={c}
                  onRename={(name) => guard(() => flint.updateCalendarAccount(c.id, { name }), "Couldn't rename the calendar. Try again.")}
                  onAddresses={(extraAddresses) => guard(() => flint.updateCalendarAccount(c.id, { extraAddresses }), "Couldn't update the addresses. Try again.")}
                  onRemove={() => guard(async () => { await flint.removeCalendarAccount(c.id); setOpen(null); }, "Couldn't remove the calendar. Try again.")}
                  onSignIn={c.kind === "google" ? () => guard(() => flint.addGoogleCalendarAccount({ loginHint: c.email }), "Google sign-in didn't finish. Try again.") : undefined}
                />
              ) : null}
            </div>
          );
        })}
        {!loading && list.length === 0 ? <p className={styles.empty}>No calendars yet. Without one, invitations are answered by email only.</p> : null}
      </div>

      {uncovered.length > 0 ? (
        <div className={styles.group}>
          <h3 className={`t-label ${styles.groupLabel}`}>Accounts without a calendar</h3>
          <p className={styles.muted}>Invitations to these are answered by email only.</p>
          <div className={styles.listTop}>
            {uncovered.map((a) => (
              <div key={a.id} className={styles.row}>
                <span className={styles.rowGrow}>
                  <span className={`${styles.rowTitle} ${styles.block}`}>{a.email}</span>
                </span>
                <Button variant="ghost" aria-label={`Add a calendar for ${a.email}`} onClick={() => setChoosing(a.email)}>Add calendar</Button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <CalendarPrefs />

      <Dialog open={choosing !== null} onClose={() => setChoosing(null)} title="Add a calendar" width={460}>
        <div className={styles.stack}>
          {choosing ? <p>Pick where {choosing} keeps its calendar.</p> : null}
          <ProviderList>
            {KINDS.map((k) => <ProviderRow key={k} mark={k} label={KIND_LABEL[k]} onClick={() => start(k, choosing || undefined)} />)}
          </ProviderList>
        </div>
      </Dialog>
      <AddCalendarDialog
        kind={kind}
        address={address}
        onClose={() => setKind(null)}
        onBack={() => { setKind(null); setChoosing(address ?? ""); }}
        onAdded={(c) => { setKind(null); setOpen(c.id); refetch(); toast.show({ message: `${c.name} added` }); }}
      />
    </SectionPage>
  );
}
