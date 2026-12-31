import { useCallback, useEffect, useState } from "react";
import type { MacCalendarAccess } from "@flint/core/calendar/types";
import { flint } from "../../../lib/api";
import { useToast } from "../../../ui";
import { errorText } from "../useAccounts";

/** Whether macOS lets Penfold read this Mac's calendars, and asking for it. */
export function useMacCalendars() {
  const toast = useToast();
  const [access, setAccess] = useState<MacCalendarAccess | null>(null);
  useEffect(() => {
    const read = () => void flint.macCalendarAccess().then(setAccess, () => undefined);
    read();
    // Permission can change in System Settings while Penfold is behind it.
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  /** Turns them on, after macOS asked the user the first time. */
  const turnOn = useCallback(async () => {
    try {
      const next = await flint.requestMacCalendarAccess();
      setAccess(next);
      if (next.events !== "granted" && next.reminders !== "granted") toast.show({ message: "macOS didn't allow it. Turn on Penfold in System Settings, Privacy & Security, Calendars.", level: "error" });
    } catch (err) {
      toast.show({ message: errorText(err, "Couldn't ask macOS for the calendars. Try again."), level: "error" });
    }
  }, [toast]);
  return { available: access !== null && access.events !== "unsupported", blocked: access?.events === "denied" && access.reminders === "denied", turnOn };
}
