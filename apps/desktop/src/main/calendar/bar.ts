import type { FlintService } from "@flint/core/service/index";
import { logger } from "@flint/core/log";
import type { CalendarEvent, CalendarSettings } from "@flint/core/types";
import { Menu, Notification, Tray, globalShortcut, ipcMain, nativeImage, shell, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { CHANNELS } from "../../preload/channels";
import { isSafeExternalUrl } from "../ipc-core";
import { alertsFor, meetingToJoin, menuBarText, until } from "@flint/core/calendar/menuBar";
import { DAY_ICONS, TRAY_ICON } from "./tray-icon";
import { CARD_ACTIONS, type CardAction } from "../../preload/event-card";
import { createSoftener } from "./soften";
import { createAlertWindow, createPanel } from "./windows";

const log = logger("calendar-bar");
const DAY = 86_400_000;
/** setTimeout can't wait longer than this; the minute tick plans again anyway. */
const PLAN_AHEAD_MS = 2 * 60_000;
/** An alert can come four weeks before its event. */
const READ_DAYS = 29;
const LATER_MAX = 40_320;

export type CalendarBar = ReturnType<typeof createCalendarBar>;

/** The calendar outside the window: the menu bar item and its panel, alerts before events, and the join shortcut. */
export function createCalendarBar(opts: { panelUrl: string; appOrigin: string; getService: () => FlintService | null; openApp: (action: string, arg?: string) => void }) {
  const panel = createPanel({ url: opts.panelUrl, appOrigin: opts.appOrigin, onShown: (win) => win.webContents.send(CHANNELS.panelShown) });
  const soften = createSoftener();
  const alertWindow = createAlertWindow({ url: opts.panelUrl, appOrigin: opts.appOrigin, soften: (area) => soften(settings?.alertBlur ? area : null) });
  let settings: CalendarSettings | null = null;
  let events: CalendarEvent[] = [];
  let tray: Tray | null = null;
  let minute: ReturnType<typeof setTimeout> | null = null;
  let alertTimers: ReturnType<typeof setTimeout>[] = [];
  let keys: string[] = [];
  let stopped = false;
  const alerted = new Set<string>();
  const later = new Map<string, number>();

  const join = (e: CalendarEvent | null): boolean => {
    const url = e?.conference?.url;
    if (!isSafeExternalUrl(url)) return false;
    void shell.openExternal(url);
    if (e) alertWindow.close(e.id);
    return true;
  };
  /** What the reminder bar shows comes first. */
  const toJoin = (): CalendarEvent | null => events.find((e) => e.id === alertWindow.shown() && e.conference?.url) ?? meetingToJoin(events, Date.now());
  const note = (title: string, body: string): void => { if (Notification.isSupported()) new Notification({ title, body, silent: true }).show(); };

  const alert = (e: CalendarEvent): void => {
    if (settings?.alertStyle === "window") { alertWindow.show(e, settings.alertSound); return; }
    if (!Notification.isSupported()) return;
    const call = Boolean(e.conference?.url);
    const body = [e.start > Date.now() ? `Starts ${until(e, Date.now())}` : "Starting now", e.location ?? e.conference?.label].filter(Boolean).join(" · ");
    const n = new Notification({ title: e.title, body, silent: !settings?.alertSound, ...(call ? { actions: [{ type: "button" as const, text: "Join" }] } : {}) });
    n.on("action", () => join(e));
    n.on("click", () => opts.openApp("calendar", JSON.stringify({ at: e.start, id: e.id })));
    n.show();
  };

  const plan = (): void => {
    alertTimers.forEach(clearTimeout);
    alertTimers = [];
    if (!settings || stopped) return;
    const now = Date.now();
    for (const a of alertsFor(events, settings, now)) {
      if (alerted.has(a.key) || a.at > now + PLAN_AHEAD_MS) continue;
      // Snoozed: nothing more about this event until then.
      if (a.at <= (later.get(a.event.id) ?? 0)) { alerted.add(a.key); continue; }
      alertTimers.push(setTimeout(() => { if (!alerted.has(a.key)) { alerted.add(a.key); alert(a.event); } }, Math.max(0, a.at - now)));
    }
    for (const [id, at] of later) {
      if (at > now + PLAN_AHEAD_MS) continue;
      alertTimers.push(setTimeout(() => { later.delete(id); const e = events.find((x) => x.id === id); if (e && e.end > Date.now()) alert(e); }, Math.max(0, at - now)));
    }
  };

  const draw = (): void => {
    if (!tray || !settings) return;
    const text = menuBarText(events, settings, Date.now());
    // With nothing to say, the icon keeps the item findable.
    const icon = settings.menuBarItems.includes("icon") || !text;
    const image = icon ? nativeImage.createFromBuffer(Buffer.from(settings.menuBarIcon === "day" ? DAY_ICONS[new Date().getDate() - 1]! : TRAY_ICON, "base64"), { scaleFactor: 2 }) : nativeImage.createEmpty();
    image.setTemplateImage(true);
    tray.setImage(image);
    tray.setTitle(text ? (icon ? ` ${text}` : text) : "", { fontType: "monospacedDigit" });
  };

  const read = async (): Promise<void> => {
    const service = opts.getService();
    if (!service || !settings || stopped || (!settings.menuBar && settings.alertStyle === "off")) return;
    const midnight = new Date().setHours(0, 0, 0, 0);
    try {
      events = (await service.listEvents({ from: midnight, to: midnight + READ_DAYS * DAY })).events;
    } catch (err) {
      log.warn("couldn't read events", { message: String(err) });
    }
    draw();
    plan();
  };

  const tick = (): void => {
    draw();
    plan();
    // Events further out than what was read come in as the days pass.
    if (new Date().getMinutes() % 30 === 0) void read();
    minute = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 20);
  };

  const bindKeys = (): void => {
    keys.forEach((k) => globalShortcut.unregister(k));
    keys = [];
    // Taken from other apps only while the menu bar item is on.
    if (!settings?.menuBar) return;
    const bind = (key: string, run: () => void): void => {
      if (!key) return;
      try {
        if (globalShortcut.register(key, run)) keys.push(key);
        else log.warn("shortcut is taken", { key });
      } catch (err) {
        log.warn("shortcut can't be used", { key, message: String(err) });
      }
    };
    bind(settings.joinShortcut, () => { if (!join(toJoin())) note("No meeting to join", "Nothing with a video link is coming up."); });
    bind(settings.panelShortcut, () => { if (tray) panel.toggle(tray); });
  };

  const apply = (next: CalendarSettings): void => {
    settings = next;
    if (next.alertStyle === "off") later.clear();
    if (next.alertStyle !== "window") alertWindow.destroy();
    plan();
    if (next.menuBar && !tray) {
      tray = new Tray(nativeImage.createEmpty());
      tray.setToolTip("Penfold Calendar");
      tray.on("click", () => { if (tray) panel.toggle(tray); });
      tray.on("right-click", () => {
        const call = meetingToJoin(events, Date.now());
        tray?.popUpContextMenu(Menu.buildFromTemplate([
          { label: call ? `Join ${call.title}` : "No meeting to join", enabled: Boolean(call), click: () => { join(call); } },
          { type: "separator" },
          { label: "Open Calendar", click: () => opts.openApp("calendar") },
          { label: "Calendar Settings...", click: () => opts.openApp("settings", "calendars") },
          { type: "separator" },
          { label: "Hide from Menu Bar", click: () => { void opts.getService()?.updateSettings({ calendar: { menuBar: false } }); } },
        ]));
      });
    } else if (!next.menuBar && tray) {
      panel.destroy();
      tray.destroy();
      tray = null;
    }
    draw();
    bindKeys();
    void read();
  };

  const mine = (e: IpcMainInvokeEvent): boolean => windows().some((w) => w.webContents === e.sender);
  const windows = (): BrowserWindow[] => [panel.window(), panel.card.window(), alertWindow.window()].filter((w): w is BrowserWindow => w !== null && !w.isDestroyed());
  ipcMain.handle(CHANNELS.panelHide, (e) => { if (mine(e)) { if (e.sender === alertWindow.window()?.webContents) alertWindow.close(); else panel.hide(); } });
  ipcMain.handle(CHANNELS.panelOpen, (e, action: unknown, arg: unknown) => {
    if (!mine(e) || typeof action !== "string") return;
    panel.hide();
    opts.openApp(action, typeof arg === "string" ? arg : undefined);
  });
  const from = (e: IpcMainInvokeEvent, w: BrowserWindow | null): boolean => w !== null && !w.isDestroyed() && e.sender === w.webContents;
  ipcMain.handle(CHANNELS.cardShow, (e, t: unknown) => {
    if (!from(e, panel.window())) return;
    const { kind, draft, id, start, y } = (t ?? {}) as Record<string, unknown>;
    if (kind === "compose" && draft && typeof draft === "object") return panel.card.show({ kind, draft });
    panel.card.show(typeof id === "string" && Number.isFinite(start) && Number.isFinite(y) ? { kind: "event", id, start: start as number, y: y as number } : null);
  });
  ipcMain.handle(CHANNELS.cardNow, (e) => (from(e, panel.card.window()) ? panel.card.target() : null));
  ipcMain.handle(CHANNELS.cardFit, (e, height: unknown) => (from(e, panel.card.window()) && typeof height === "number" && height > 0 ? panel.card.fit(panel.window(), height) : null));
  ipcMain.handle(CHANNELS.cardAct, (e, action: unknown, what: unknown) => {
    if (from(e, panel.card.window()) && CARD_ACTIONS.some((a) => a === action) && typeof what === "string") panel.act(action as CardAction, what);
  });
  ipcMain.handle(CHANNELS.alertLater, (e, id: unknown, minutes: unknown) => {
    if (!mine(e) || typeof id !== "string" || typeof minutes !== "number" || !(minutes > 0 && minutes <= LATER_MAX)) return;
    later.set(id, Date.now() + minutes * 60_000);
    alertWindow.close(id);
    plan();
  });
  ipcMain.handle(CHANNELS.alertSmall, (e, on: unknown) => { if (e.sender === alertWindow.window()?.webContents) alertWindow.small(on === true); });

  return {
    windows,
    start: (first: CalendarSettings): void => { apply(first); tick(); },
    apply,
    changed: (): void => { void read(); },
    stop: (): void => {
      stopped = true;
      clearTimeout(minute ?? undefined);
      alertTimers.forEach(clearTimeout);
      keys.forEach((k) => globalShortcut.unregister(k));
      panel.destroy();
      alertWindow.destroy();
      tray?.destroy();
      tray = null;
    },
  };
}
