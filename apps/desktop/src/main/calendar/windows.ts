import { fileURLToPath } from "node:url";
import { BrowserWindow, nativeTheme, screen, type Rectangle, type Tray } from "electron";
import { lockNavigation } from "../security";
import { planeBackground } from "../theme";
import { CHANNELS } from "../../preload/channels";
import type { CardAction, CardPlace, CardTarget } from "../../preload/event-card";

// The menu bar panel and the meeting alert: small windows over everything, showing panel.html.
const PANEL = { width: 344, height: 760, minHeight: 420 } as const;
/** The bar at the bottom of the screen with room around it for its shadow, and the pill it folds into. AlertWindow.module.css has the shapes. */
const ALERT = { width: 568, height: 112 } as const;
const PILL = { width: 220, height: 84 } as const;
/** An event's card, and the room around it for its shadow and arrow. EventCard.module.css has the same numbers. */
const CARD = { width: 320, near: 10, far: 28, top: 8, bottom: 36 } as const;
/** The new-event card is wider than the panel and floats over its middle. The room around it is for its pickers. */
const COMPOSE = { width: 540 } as const;
/** The arrow stays off the card's round corners. */
const ARROW_IN = 24;
/** The card fades before its window goes. */
const CARD_LEAVES_MS = 130;
/** Focus moving between the panel and its card is in neither for a moment. */
const FOCUS_MOVES_MS = 40;
/** A panel nobody opened for this long gives its memory back. */
const IDLE_MS = 10 * 60_000;
const GAP = 6;

export type PanelOptions = { url: string; appOrigin: string };

function floating(opts: PanelOptions, size: { width: number; height: number }, query: string, clear = false): BrowserWindow {
  const win = new BrowserWindow({
    ...size, show: false, frame: false, type: "panel", resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    ...(clear ? { transparent: true, hasShadow: false } : { backgroundColor: planeBackground(nativeTheme.shouldUseDarkColors) }),
    webPreferences: { preload: fileURLToPath(new URL("../preload/index.cjs", import.meta.url)), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  win.setAlwaysOnTop(true, "pop-up-menu");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  lockNavigation(win, opts.appOrigin);
  const theme = (): void => { if (!clear && !win.isDestroyed()) win.setBackgroundColor(planeBackground(nativeTheme.shouldUseDarkColors)); };
  nativeTheme.on("updated", theme);
  win.on("closed", () => nativeTheme.off("updated", theme));
  void win.loadURL(`${opts.url}?${query}`);
  return win;
}

/** Under the menu bar item, kept on its screen. */
export function placeUnder(item: Rectangle, size: { width: number; height: number }, area: Rectangle): { x: number; y: number } {
  const x = Math.round(item.x + item.width / 2 - size.width / 2);
  return { x: Math.min(area.x + area.width - size.width - GAP, Math.max(area.x + GAP, x)), y: Math.round(Math.max(area.y, item.y + item.height) + GAP) };
}

/** Beside the panel, level with the row: on its left when there is room. The arrow is where the row is, in the window. */
export function placeCard(panel: Rectangle, y: number, height: number, area: Rectangle): { bounds: Rectangle } & CardPlace {
  const width = CARD.near + CARD.width + CARD.far;
  const side = panel.x - width >= area.x ? "right" : "left";
  const tall = Math.min(height, area.height - CARD.top - GAP);
  const row = panel.y + y;
  const top = Math.max(area.y + CARD.top, Math.min(Math.round(row - tall / 2), area.y + area.height - GAP - tall));
  return {
    bounds: { x: side === "right" ? panel.x - width : panel.x + panel.width, y: top - CARD.top, width, height: tall + CARD.top + CARD.bottom },
    arrow: CARD.top + Math.max(ARROW_IN, Math.min(tall - ARROW_IN, row - top)), side,
  };
}

/** Over the panel and as tall, so the card in it sits in the panel's middle. */
export function placeCompose(panel: Rectangle, area: Rectangle): Rectangle {
  const x = Math.round(panel.x + panel.width / 2 - COMPOSE.width / 2);
  return { x: Math.max(area.x, Math.min(x, area.x + area.width - COMPOSE.width)), y: panel.y, width: COMPOSE.width, height: panel.height };
}

/** The window for an event's details or a new event. Made with the panel and kept, so it opens at once. */
function createCard(opts: PanelOptions, onLeave: () => void, onClosed: () => void) {
  let win: BrowserWindow | null = null;
  let target: CardTarget | null = null;
  let leaving: ReturnType<typeof setTimeout> | null = null;
  const make = (): void => {
    if (win) return;
    const made = floating(opts, { width: CARD.near + CARD.width + CARD.far, height: 400 }, "view=card", true);
    win = made;
    made.on("blur", onLeave);
    made.on("closed", () => { if (win !== made) return; win = null; target = null; onClosed(); });
  };
  return {
    make,
    window: () => win,
    target: () => target,
    show: (next: CardTarget | null, now = false): void => {
      if (!next && !target && !now) return;
      clearTimeout(leaving ?? undefined);
      target = next;
      if (next) make();
      win?.webContents.send(CHANNELS.cardNow, next);
      if (next) return;
      if (now) win?.hide();
      else leaving = setTimeout(() => win?.hide(), CARD_LEAVES_MS);
    },
    /** The card is drawn and this tall: its window goes where it belongs and appears. The panel keeps the keyboard. */
    fit: (panel: BrowserWindow | null, height: number): CardPlace | null => {
      if (!win || !target || !panel?.isVisible()) return null;
      const area = screen.getDisplayMatching(panel.getBounds()).workArea;
      if (target.kind === "compose") {
        win.setBounds(placeCompose(panel.getBounds(), area));
        win.show();
        return { arrow: 0, side: "right" };
      }
      const at = placeCard(panel.getBounds(), target.y, Math.round(height), area);
      win.setBounds(at.bounds);
      if (!win.isVisible()) win.showInactive();
      return { arrow: at.arrow, side: at.side };
    },
    /** The panel hides: details close with it, and a half-written event waits for it to come back. */
    park: (): boolean => { if (target?.kind !== "compose") return false; win?.hide(); return true; },
    resume: (panel: BrowserWindow): void => { if (target?.kind === "compose" && win) { win.setBounds(placeCompose(panel.getBounds(), screen.getDisplayMatching(panel.getBounds()).workArea)); win.show(); } },
    destroy: (): void => { clearTimeout(leaving ?? undefined); target = null; const old = win; win = null; old?.destroy(); },
  };
}

export function createPanel(opts: PanelOptions & { onShown: (win: BrowserWindow) => void }) {
  let win: BrowserWindow | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let height: number = PANEL.height;
  let hiddenAt = 0;
  const leave = (): void => { setTimeout(() => {
    if (win?.isVisible() && !win.isFocused() && !card.window()?.isFocused() && !win.webContents.isDevToolsOpened()) hide();
  }, FOCUS_MOVES_MS); };
  const card = createCard(opts, leave, () => { win?.webContents.send(CHANNELS.cardAct, "hidden", ""); });
  const act = (action: CardAction, what: string): void => {
    card.show(null);
    if (!win) return;
    // Something to save is saved even when the panel has just gone.
    if (win.isVisible()) win.focus();
    win.webContents.send(CHANNELS.cardAct, action, what);
  };
  const hide = (): void => {
    if (!win?.isVisible()) return;
    hiddenAt = Date.now();
    const waits = card.park();
    if (!waits) { card.show(null, true); win.webContents.send(CHANNELS.cardAct, "hidden", ""); }
    win.hide();
    // A half-written event is only in these windows.
    if (!waits) idle = setTimeout(() => { win?.destroy(); card.destroy(); }, IDLE_MS);
  };
  const show = (tray: Tray): void => {
    clearTimeout(idle ?? undefined);
    const item = tray.getBounds();
    const area = screen.getDisplayMatching(item).workArea;
    const size = { width: PANEL.width, height: Math.min(height, area.height - 2 * GAP) };
    const fresh = !win;
    if (!win) {
      win = floating(opts, size, "view=panel");
      win.setResizable(true);
      win.setMinimumSize(PANEL.width, PANEL.minHeight);
      win.setMaximumSize(PANEL.width, 1200);
      win.on("blur", leave);
      win.on("resized", () => { if (win) height = win.getBounds().height; });
      win.on("closed", () => { win = null; });
    }
    win.setBounds({ ...placeUnder(item, size, area), ...size });
    const reveal = (): void => { if (win) { win.show(); opts.onShown(win); card.make(); card.resume(win); } };
    if (fresh) win.once("ready-to-show", reveal);
    else reveal();
  };
  return {
    window: () => win,
    hide,
    card,
    act,
    /** A press on the menu bar item first takes focus from the panel, which hides it: that press means "close". */
    toggle: (tray: Tray): void => { if (win?.isVisible()) hide(); else if (Date.now() - hiddenAt > 250) show(tray); },
    destroy: (): void => { clearTimeout(idle ?? undefined); card.destroy(); win?.destroy(); win = null; },
  };
}

/** In the middle of the bottom edge, above the Dock. */
export function placeAtBottom(size: { width: number; height: number }, area: Rectangle): Rectangle {
  return { x: Math.round(area.x + (area.width - size.width) / 2), y: area.y + area.height - size.height, ...size };
}

/** The bar that names the event about to start. One at a time: the soonest is on top, and the others wait under it. */
export function createAlertWindow(opts: PanelOptions & { soften: (area: Rectangle | null) => void }) {
  type Alert = { id: string; start: number };
  let win: BrowserWindow | null = null;
  let stack: Alert[] = [];
  /** Taken away by us; closed any other way (⌘W), it counts as dismissed. */
  const drop = (): void => { const old = win; win = null; old?.destroy(); };
  const draw = (sound = false): void => {
    drop();
    const top = stack[0];
    if (!top) { opts.soften(null); return; }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const next = floating(opts, ALERT, `view=alert&event=${encodeURIComponent(top.id)}${sound ? "&sound=1" : ""}`, true);
    win = next;
    next.setBounds(placeAtBottom(ALERT, area));
    next.once("ready-to-show", () => { if (!next.isDestroyed()) { next.showInactive(); opts.soften(area); } });
    next.on("closed", () => { if (win !== next) return; win = null; stack = stack.slice(1); draw(); });
  };
  return {
    window: () => win,
    shown: () => stack[0]?.id ?? null,
    show: ({ id, start }: Alert, sound: boolean): void => {
      stack = [{ id, start }, ...stack.filter((a) => a.id !== id)].sort((a, b) => a.start - b.start);
      if (stack[0]!.id === id) draw(sound);
    },
    /** Closes the event's bar, or the one on top. The next one comes up. */
    close: (id = stack[0]?.id): void => {
      const top = stack[0]?.id === id;
      stack = stack.filter((a) => a.id !== id);
      if (top) draw();
    },
    small: (on: boolean): void => {
      if (!win) return;
      const area = screen.getDisplayMatching(win.getBounds()).workArea;
      win.setBounds(placeAtBottom(on ? PILL : ALERT, area));
      opts.soften(on ? null : area);
    },
    destroy: (): void => { stack = []; opts.soften(null); drop(); },
  };
}
