import type { PairingUiEvent } from "@flint/core/pairing/controller";
import type { PairedDevice } from "@flint/core/pairing/devices";
import type { CardAction, CardPlace, CardTarget } from "../../../preload/event-card";
import type { UpdateSnapshot } from "../../../preload/update-status";
import { readStored, writeStored } from "./storage";

/** Shape of window.flintHost (declared by preload). Kept local so renderer code needs no global augmentation. */
export type FlintHost = {
  platform: string;
  openExternal(url: string): Promise<void> | void;
  /** Whether Penfold opens email links on this computer (null: this build cannot), and making it so. */
  mailLinks?: { taken(): Promise<boolean | null>; take(): Promise<void> };
  onOpenThread(cb: (threadId: number) => void): () => void;
  onMenu(cb: (action: string, arg?: string) => void): () => void;
  /** Opens the bundled browser extension folder in Finder. */
  revealExtension?(family: "chromium" | "firefox"): Promise<void>;
  /** Opens the Penfold extension in Claude Desktop, or shows the skill to upload there in Finder. */
  claudeDesktop?(what: "extension" | "skill"): Promise<void>;
  /** Set up iPhone. Missing in the web build and in older preloads. */
  pairing?: {
    start(): Promise<void>;
    approve(includePasswords: boolean): Promise<void>;
    cancel(): Promise<void>;
    devices(): Promise<PairedDevice[]>;
    forget(pairedAt: number): Promise<PairedDevice[]>;
    onEvent(cb: (event: PairingUiEvent) => void): () => void;
  };
  /** The menu bar panel and the meeting alert. Main ignores these from the main window. */
  panel?: {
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
  /** App updates. Missing in the web build. */
  updates?: {
    status(): Promise<UpdateSnapshot | null>;
    check(): Promise<void>;
    /** Restarts into the downloaded update. */
    install(): Promise<void>;
    onChange(cb: (status: UpdateSnapshot) => void): () => void;
  };
  /** Absolute path of a dropped or picked file (Electron removed File.path). */
  getPathForFile?(file: File): string;
  /** Scales the whole window. Missing in the web build and in older preloads. */
  setZoomFactor?(factor: number): void;
};

export function getHost(): FlintHost | undefined {
  return (window as unknown as { flintHost?: FlintHost }).flintHost;
}

export function openExternal(url: string): void {
  const host = getHost();
  if (host) void host.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

export function isMac(): boolean {
  const p = getHost()?.platform;
  return p ? p === "darwin" : /Mac/.test(navigator.platform);
}

export type TextSize = "small" | "default" | "large" | "larger";

/** Settings, Appearance, Text size. Stored per device; the window zoom scales every pane alike. */
export const TEXT_SIZES: { value: TextSize; label: string; factor: number }[] = [
  { value: "small", label: "Small", factor: 0.9 },
  { value: "default", label: "Default", factor: 1 },
  { value: "large", label: "Large", factor: 1.1 },
  { value: "larger", label: "Larger", factor: 1.25 },
];

const TEXT_SIZE_KEY = "flint.textSize";

export function readTextSize(): TextSize {
  const raw = readStored(TEXT_SIZE_KEY);
  return TEXT_SIZES.find((t) => t.value === raw)?.value ?? "default";
}

/** Applies a text size to the window and, with `persist`, remembers it on this device. */
export function applyTextSize(size: TextSize, persist = false): void {
  const hit = TEXT_SIZES.find((t) => t.value === size) ?? TEXT_SIZES[1]!;
  if (persist) writeStored(TEXT_SIZE_KEY, hit.value);
  getHost()?.setZoomFactor?.(hit.factor);
}
