import type { FlintApi } from "@flint/core/api";
import type { PairingUiEvent } from "@flint/core/pairing/controller";
import type { PairedDevice } from "@flint/core/pairing/devices";
import type { CardAction, CardPlace, CardTarget } from "./event-card";
import type { UpdateSnapshot } from "./update-status";

/** Action strings sent by the native menu and by mailto links. */
export type MenuAction = string;

export interface FlintHost {
  platform: NodeJS.Platform;
  /** Opens http, https and mailto links in the system handler. Other schemes reject. */
  openExternal(url: string): Promise<void>;
  /** Email links on this computer. `taken` is null in builds macOS could not open again, which must not claim them. */
  mailLinks: { taken(): Promise<boolean | null>; take(): Promise<void> };
  /** Fires when the user clicks a notification. Returns an unsubscribe function. */
  onOpenThread(cb: (threadId: number) => void): () => void;
  /** Fires on native menu clicks and mailto links ("compose" with the address as arg). */
  onMenu(cb: (action: MenuAction, arg?: string) => void): () => void;
  /** The menu bar panel and the meeting alert. Main ignores these from the main window. */
  panel: {
    hide(): Promise<void>;
    /** Opens the main window and runs a menu action there. */
    open(action: string, arg?: string): Promise<void>;
    /** Closes the alert and shows it again in some minutes. */
    later(eventId: string, minutes: number): Promise<void>;
    /** Fits the alert's window to the small pill, or back to the whole bar. */
    small(on: boolean): Promise<void>;
    onShown(cb: () => void): () => void;
    /** Shows an event's details beside the panel, or the card for a new one over it; null closes it. */
    card(target: CardTarget | null): Promise<void>;
    /** The card's side: which event to show, now and from then on. */
    onCard(cb: (target: CardTarget | null) => void): () => void;
    /** Fits the card's window to its height and says where its arrow goes. */
    fit(height: number): Promise<CardPlace | null>;
    /** Closes the card and has the panel do the rest. */
    act(action: CardAction, what: string): Promise<void>;
    onAct(cb: (action: CardAction, what: string) => void): () => void;
  };
  /** Scales the whole window (Settings, Appearance, Text size). Values outside 0.5 to 2 are ignored. */
  setZoomFactor(factor: number): void;
  /** Opens the bundled browser extension folder ("chromium" or "firefox") in Finder. Rejects when this build does not ship it. */
  revealExtension(family: "chromium" | "firefox"): Promise<void>;
  /** Opens the Penfold extension in Claude Desktop, or shows the skill to upload there in Finder. Rejects when this build does not ship them. */
  claudeDesktop(what: "extension" | "skill"): Promise<void>;
  /** Set up iPhone: one session at a time. The code and the bundle never reach the window; only the QR image and the six digits do. */
  pairing: {
    start(): Promise<void>;
    approve(includePasswords: boolean): Promise<void>;
    cancel(): Promise<void>;
    devices(): Promise<PairedDevice[]>;
    forget(pairedAt: number): Promise<PairedDevice[]>;
    onEvent(cb: (event: PairingUiEvent) => void): () => void;
  };
  /** App updates. The status is null in builds that do not update themselves. */
  updates: {
    status(): Promise<UpdateSnapshot | null>;
    check(): Promise<void>;
    /** Restarts into the downloaded update. */
    install(): Promise<void>;
    onChange(cb: (status: UpdateSnapshot) => void): () => void;
  };
  /** Registers a handler to run when the app quits, before the mail engine closes; quitting waits for it (with a cap). Returns an unsubscribe function. */
  onFlushDrafts(cb: () => Promise<unknown>): () => void;
  /** Absolute path of a dropped or picked file, or an empty string when it has none. */
  getPathForFile(file: File): string;
}

declare global {
  interface Window {
    flint: FlintApi;
    flintHost: FlintHost;
  }
}
