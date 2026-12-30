import { fileURLToPath } from "node:url";
import { BrowserWindow, nativeTheme, screen, type Rectangle, type Tray } from "electron";
import { lockNavigation } from "../security";
import { planeBackground } from "../theme";

// The menu bar panel and the meeting alert: small windows over everything, showing panel.html.
const PANEL = { width: 344, height: 760, minHeight: 420 } as const;
const ALERT = { width: 372, height: 148 } as const;
/** A panel nobody opened for this long gives its memory back. */
const IDLE_MS = 10 * 60_000;
const GAP = 6;

export type PanelOptions = { url: string; appOrigin: string };

function floating(opts: PanelOptions, size: { width: number; height: number }, query: string): BrowserWindow {
  const win = new BrowserWindow({
    ...size, show: false, frame: false, type: "panel", resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    backgroundColor: planeBackground(nativeTheme.shouldUseDarkColors),
    webPreferences: { preload: fileURLToPath(new URL("../preload/index.cjs", import.meta.url)), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  win.setAlwaysOnTop(true, "pop-up-menu");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  lockNavigation(win, opts.appOrigin);
  const theme = (): void => { if (!win.isDestroyed()) win.setBackgroundColor(planeBackground(nativeTheme.shouldUseDarkColors)); };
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

export function createPanel(opts: PanelOptions & { onShown: (win: BrowserWindow) => void }) {
  let win: BrowserWindow | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let height: number = PANEL.height;
  let hiddenAt = 0;
  const hide = (): void => {
    if (!win?.isVisible()) return;
    hiddenAt = Date.now();
    win.hide();
    idle = setTimeout(() => win?.destroy(), IDLE_MS);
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
      win.on("blur", () => { if (!win?.webContents.isDevToolsOpened()) hide(); });
      win.on("resized", () => { if (win) height = win.getBounds().height; });
      win.on("closed", () => { win = null; });
    }
    win.setBounds({ ...placeUnder(item, size, area), ...size });
    const reveal = (): void => { if (win) { win.show(); opts.onShown(win); } };
    if (fresh) win.once("ready-to-show", reveal);
    else reveal();
  };
  return {
    window: () => win,
    hide,
    /** A press on the menu bar item first takes focus from the panel, which hides it: that press means "close". */
    toggle: (tray: Tray): void => { if (win?.isVisible()) hide(); else if (Date.now() - hiddenAt > 250) show(tray); },
    destroy: (): void => { clearTimeout(idle ?? undefined); win?.destroy(); win = null; },
  };
}

/** One alert window that shows the latest event to alert about. */
export function createAlertWindow(opts: PanelOptions) {
  let win: BrowserWindow | null = null;
  return {
    window: () => win,
    show: (eventId: string): void => {
      win?.destroy();
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const next = floating(opts, ALERT, `view=alert&event=${encodeURIComponent(eventId)}`);
      win = next;
      next.setBounds({ x: area.x + area.width - ALERT.width - 14, y: area.y + 14, ...ALERT });
      next.once("ready-to-show", () => { if (!next.isDestroyed()) next.showInactive(); });
      next.on("closed", () => { if (win === next) win = null; });
    },
    close: (): void => { win?.destroy(); win = null; },
  };
}
