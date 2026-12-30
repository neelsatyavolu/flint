import type { Address } from "@flint/core";
import { openComposer } from "../features/compose/composerStore";
import { showInCalendar } from "../features/calendar/calendarStore";
import { dayOf } from "../features/calendar/dates";
import { askEmpty } from "../state/deleteForever";
import { navStore } from "../state/nav";
import { travel } from "../state/navHistory";
import type { AppCommands } from "./useAppCommands";

/** From the menu bar or an alert: `arg` is JSON with a time and maybe an event. */
function openCalendar(arg: string | undefined): void {
  const { at, id } = arg ? (JSON.parse(arg) as { at?: number; id?: string }) : {};
  showInCalendar(dayOf(at ?? Date.now()), id ?? null);
}

type Prefilled = { to: Address[]; cc?: Address[]; bcc?: Address[]; subject: string; html?: string };

/** A new message with what `arg` (JSON) fills in. */
export function openMessage(arg: string | undefined): void {
  if (arg) openComposer({ mode: "new", ...(JSON.parse(arg) as Prefilled) });
}

/** Handles an action string from the native menu or a mailto link. Returns false for unknown actions. */
export function handleMenuAction(action: string, arg: string | undefined, cmds: AppCommands): boolean {
  const nav = navStore.getState();
  switch (action) {
    case "settings": nav.openSettings(arg); return true;
    case "calendar": openCalendar(arg); return true;
    case "compose":
      if (arg) openComposer({ mode: "new", to: arg.split(",").map((address) => ({ name: "", address })) });
      else cmds.compose();
      return true;
    // From the menu bar's event card, or an email link: who to write to, and what about.
    case "mail-guests":
    case "mailto": openMessage(arg); return true;
    case "toggle-sidebar": cmds.toggleSidebar(); return true;
    case "layout:split": cmds.setLayout("split"); return true;
    case "layout:full": cmds.setLayout("full"); return true;
    case "reply": cmds.reply("reply"); return true;
    case "reply-all": cmds.reply("replyAll"); return true;
    case "forward": cmds.reply("forward"); return true;
    case "archive": cmds.archive(); return true;
    case "trash": cmds.trash(); return true;
    case "pin": cmds.togglePin(); return true;
    case "snooze": cmds.snooze(); return true;
    case "mark-unread": cmds.toggleRead(); return true;
    case "shortcuts": nav.showOverlay("shortcuts"); return true;
    case "go:inbox": nav.go({ view: "inbox" }); return true;
    case "go:sent": nav.go({ view: "sent" }); return true;
    case "go:drafts": nav.go({ view: "drafts" }); return true;
    case "go:pins": nav.go({ view: "pinned" }); return true;
    case "go:snoozed": nav.go({ view: "snoozed" }); return true;
    case "go:archive": nav.go({ view: "archive" }); return true;
    case "go:trash": nav.go({ view: "trash" }); return true;
    case "back": travel("back"); return true;
    case "forward-place": travel("forward"); return true;
    case "empty-trash": askEmpty("trash"); return true;
    case "go:home": nav.go({ view: "home" }); return true;
    default: return false;
  }
}
