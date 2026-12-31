import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFlintService } from "@flint/core";
import { commandDirs, commandTaken, refreshCommand, wrapperScript } from "@flint/core/agent/command";
import { refreshSkill } from "@flint/core/agent/skill";
import { codesPaths } from "@flint/core/codes/contract";
import { nativeHostWrapperScript, refreshHostWrapper } from "@flint/core/codes/helper/files";
import { PORCHLIGHT_HOST } from "@flint/core/porchlight/config";
import { initLog, logger } from "@flint/core/log";
import type { FlintService } from "@flint/core/service/index";
import type { Settings } from "@flint/core/types";
import type { IpcMainEvent } from "electron";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, powerMonitor, session } from "electron";
import electronUpdater from "electron-updater";
import { CHANNELS } from "../preload/channels";
import { APP_ORIGIN, APP_URL, registerAppScheme, serveRenderer } from "./app-protocol";
import { serveAttachments } from "./attachment-protocol";
import type { AutofillManager } from "./autofill/manager";
import { createCalendarBar } from "./calendar/bar";
import { createDesktopAutofill } from "./autofill/wire";
import { badgeCount, createBadgeUpdater, type BadgeUpdater } from "./badge";
import { forwardEvents, registerIpc } from "./ipc";
import { installMenu } from "./menu";
import { parseMailto } from "./mailto";
import { createPorchlightLinkHandler, isFlintLink, LINK_SCHEMES } from "./porchlight-link";
import { createPlatform, resolveDataDir } from "./platform";
import { createRequestFilter, receiptsHostFromEndpoint } from "./request-filter";
import { secureSession } from "./security";
import { applyDefaultReceiptsEndpoint } from "./receipts-default";
import { bootstrapService } from "./service";
import { createUpdateController, type UpdateController, type UpdateMode } from "./updater";
import { createMainWindow, focusWindow, isMac } from "./window";

// Until 1.5.0 the app was called Flint. The data folder and the keychain entry that encrypts saved passwords ("Flint Safe
// Storage", named from the app's name before it is ready) keep that name so an update finds them; main() sets the new one.
app.setName("Flint");
app.setPath("userData", process.env.FLINT_DATA_DIR?.trim() || join(app.getPath("appData"), "Flint"));
registerAppScheme();

const UPDATE_FAILED_FLAG = "--update-failed";
const isDev = !app.isPackaged;
// Packaged builds never honor environment overrides for the renderer URL or the mock service.
const devUrl = isDev ? process.env.ELECTRON_RENDERER_URL : undefined;
const appUrl = devUrl ?? APP_URL;
const appOrigin = devUrl ? new URL(devUrl).origin : APP_ORIGIN;

let mainWindow: BrowserWindow | null = null;

declare const __FLINT_GOOGLE_CLIENT__: { clientId: string; clientSecret: string };
/** Set at build time (electron.vite.config.ts); empty in builds made without it. */
const BUILT_IN_GOOGLE = __FLINT_GOOGLE_CLIENT__;
/** Not a secret: Microsoft gives desktop apps an ID and no secret. Empty when the build was made without one. */
declare const __FLINT_MICROSOFT_CLIENT_ID__: string;

/** The flint CLI script: shipped in Resources/cli when packaged, apps/cli/dist in development. */
function bundledCliPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "cli", "flint.js")
    : fileURLToPath(new URL("../../../cli/dist/flint.js", import.meta.url));
}
/** The built browser extension (chromium/ and firefox/ folders): Resources/browser-extension when packaged, apps/browser-extension/dist in development. */
function bundledExtensionDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "browser-extension")
    : fileURLToPath(new URL("../../../browser-extension/dist", import.meta.url));
}
/** The penfold command and the browser helper hold the app's path, which changes when an update renames the app or the user moves it. */
function refreshInstalledPaths(dataDir: string): void {
  const log = logger("main");
  // Each on its own: a command folder that can't be written to must not leave the browser helper pointing at the old app.
  try {
    const written = refreshCommand(commandDirs(), wrapperScript(process.execPath, bundledCliPath(), true));
    if (written.length) log.info("pointed installed commands at this app", { written });
  } catch (err) {
    log.warn("could not refresh the installed commands", { message: String(err) });
  }
  try {
    if (refreshHostWrapper(codesPaths(dataDir).wrapperPath, nativeHostWrapperScript(process.execPath, bundledCliPath(), true))) log.info("pointed the browser helper at this app");
  } catch (err) {
    log.warn("could not refresh the browser helper", { message: String(err) });
  }
}
type SuspendableService = FlintService & { suspend?: () => void; setActive?: (active: boolean) => void };
let service: SuspendableService | null = null;
let autofill: AutofillManager | null = null;
let badge: BadgeUpdater | null = null;
let updates: UpdateController | null = null;
let resumeTimer: ReturnType<typeof setTimeout> | null = null;
let wakeUpdateTimer: ReturnType<typeof setTimeout> | null = null;
let awayTimer: ReturnType<typeof setTimeout> | null = null;
let rendererReady = false;
let quitting = false;
const pendingMenu: { action: string; arg?: string }[] = [];
/** flint:// links that arrived before the service and the window were ready (a cold launch from a link). */
const pendingLinks: string[] = [];
/** Opens the window again if it was closed (macOS keeps running). Set once the service is up. */
let ensureWindow: (() => void) | null = null;

const AWAY_AFTER_MS = 30_000;
const RESUME_DEBOUNCE_MS = 2_500;
const RESUME_UPDATE_DELAY_MS = 15_000;

function clearPowerTimers(): void {
  clearTimeout(resumeTimer ?? undefined);
  resumeTimer = null;
  clearTimeout(wakeUpdateTimer ?? undefined);
  wakeUpdateTimer = null;
}

function sendToRenderer(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

/** How long quitting waits for the window to save its drafts. */
const QUIT_FLUSH_MS = 3000;

/**
 * Asks the window to save unsaved drafts and waits for its answer (or QUIT_FLUSH_MS). Runs before the service stops,
 * because the page's own unload saves would reach a closed database.
 */
function flushDrafts(): Promise<void> {
  const win = mainWindow && !mainWindow.isDestroyed() && rendererReady ? mainWindow : null;
  if (!win) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      ipcMain.removeListener(CHANNELS.draftsFlushed, onAnswer);
      resolve();
    };
    const onAnswer = (e: IpcMainEvent): void => {
      if (e.sender === win.webContents) done();
    };
    const timer = setTimeout(done, QUIT_FLUSH_MS);
    ipcMain.on(CHANNELS.draftsFlushed, onAnswer);
    win.webContents.send(CHANNELS.flushDrafts);
  });
}

function sendMenu(action: string, arg?: string): void {
  if (!rendererReady) {
    pendingMenu.push({ action, arg });
    return;
  }
  sendToRenderer(CHANNELS.menu, action, arg);
}

function composeTo(url: string): void {
  const message = parseMailto(url);
  if (message) {
    focusWindow(mainWindow);
    sendMenu("mailto", JSON.stringify(message));
  }
}

function showToast(level: "info" | "error", message: string): void {
  sendToRenderer(CHANNELS.event, { type: "toast", level, message });
}

/** The Connect / Cancel question for a Porchlight pairing link. Cancel is the default for Esc. */
async function confirmPorchlight(account: string): Promise<boolean> {
  const opts = {
    type: "question" as const,
    message: `Connect Penfold to Porchlight (${account})?`,
    detail: "Penfold will send tracking numbers it finds in your mail: carrier, number, sender and subject.",
    buttons: ["Connect", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  };
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  return (await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))).response === 0;
}

const handlePorchlightLink = createPorchlightLinkHandler({
  allowedHost: PORCHLIGHT_HOST,
  peek: (code) => service!.peekPorchlight(code),
  pair: (code, opts) => service!.pairPorchlight(code, opts),
  confirm: confirmPorchlight,
  focus: () => focusWindow(mainWindow),
  notify: showToast,
});

function openFlintLink(url: string): void {
  if (!service || !rendererReady) {
    pendingLinks.push(url);
    ensureWindow?.();
    return;
  }
  handlePorchlightLink(url).catch((err: unknown) => logger("main").warn("flint link failed", { message: String(err) }));
}

/** Registers flint:// with macOS. Packaged builds also declare it in Info.plist. A dev run only claims it with FLINT_DEV_LINKS=1, so it doesn't take links from the installed Penfold. */
function registerFlintScheme(): void {
  for (const scheme of LINK_SCHEMES) {
    if (app.isPackaged) app.setAsDefaultProtocolClient(scheme);
    else if (process.env.FLINT_DEV_LINKS === "1" && process.argv[1]) app.setAsDefaultProtocolClient(scheme, process.execPath, [resolve(process.argv[1])]);
  }
}

function openWindow(dataDir: string): void {
  rendererReady = false;
  mainWindow = createMainWindow({ appUrl, appOrigin, stateFile: join(dataDir, "window.json") });
  mainWindow.webContents.on("render-process-gone", () => {
    rendererReady = false;
  });
  mainWindow.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) rendererReady = false;
  });
  mainWindow.webContents.on("did-finish-load", () => {
    rendererReady = true;
    for (const m of pendingMenu.splice(0)) sendToRenderer(CHANNELS.menu, m.action, m.arg);
    if (service) {
      for (const url of pendingLinks.splice(0)) openFlintLink(url);
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    rendererReady = false;
  });
}

async function main(): Promise<void> {
  const dataDir = resolveDataDir();
  initLog(dataDir);
  const log = logger("main");

  const platform = createPlatform(dataDir, {
    onNotificationClick: (threadId) => {
      focusWindow(mainWindow);
      if (threadId !== undefined) sendToRenderer(CHANNELS.openThread, threadId);
    },
    onNotificationAction: (action, threadId) => {
      const run = action === "archive" ? service?.archive([threadId]) : action === "trash" ? service?.trash([threadId]) : service?.markRead([threadId], true);
      run?.catch((err: unknown) => log.warn("notification action failed", { action, message: String(err) }));
    },
  });

  const filter = createRequestFilter();
  secureSession(session.defaultSession, { appOrigin, dev: isDev, filter });
  if (!devUrl) serveRenderer(fileURLToPath(new URL("../renderer", import.meta.url)));

  let resolveServiceReady!: (s: FlintService) => void;
  let rejectServiceReady!: (err: Error) => void;
  const serviceReady = new Promise<FlintService>((resolve, reject) => {
    resolveServiceReady = resolve;
    rejectServiceReady = reject;
  });
  // Prevent unhandledRejection if startup fails before any renderer IPC awaits serviceReady.
  serviceReady.catch(() => undefined);

  serveAttachments(() => service, dataDir);
  const calendarBar = createCalendarBar({
    panelUrl: devUrl ? new URL("panel.html", `${appOrigin}/`).href : `${APP_ORIGIN}/panel.html`,
    appOrigin,
    getService: () => service,
    openApp: (action, arg) => {
      ensureWindow?.();
      focusWindow(mainWindow);
      sendMenu(action, arg);
    },
  });
  app.on("will-quit", () => calendarBar.stop());
  registerIpc({ getWindow: () => mainWindow, getPanels: calendarBar.windows, getService: () => service, getUpdates: () => updates, serviceReady, appOrigin, pairing: { dataDir, secrets: platform.secrets } });
  // Packaged builds update themselves from GitHub Releases (app-update.yml is written by electron-builder).
  // settings.updates.mode is applied below once the service has loaded the settings.
  let updateMode: UpdateMode = "ask";
  // Set when the last launch ended in a failed install. Restarting by itself again could go round in circles.
  const installFailed = process.argv.includes(UPDATE_FAILED_FLAG);
  const showWindow = (): void => {
    if (!mainWindow) openWindow(dataDir);
    else focusWindow(mainWindow);
  };
  updates = app.isPackaged
    ? createUpdateController({
        updater: electronUpdater.autoUpdater,
        currentVersion: app.getVersion(),
        getMode: () => (installFailed && updateMode === "restart" ? "ask" : updateMode),
        ...(installFailed ? { problem: "The update couldn't be installed. Penfold will try again." } : {}),
        onStatus: (status) => sendToRenderer(CHANNELS.updateEvent, status),
        // The card in the window says it too, so a notification only when Penfold is not in front.
        announce: (version) => {
          if (!Notification.isSupported() || BrowserWindow.getFocusedWindow()) return;
          const note = new Notification({ title: `Penfold ${version} is ready`, body: "Restart Penfold to update, or it installs the next time you quit.", silent: true });
          note.on("click", () => showWindow());
          note.show();
        },
        restarting: (version) => {
          if (!Notification.isSupported()) return;
          new Notification({ title: `Updating to Penfold ${version}`, body: "Penfold is restarting to install it. Your drafts are saved.", silent: true }).show();
        },
        installFailed: () => {
          app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== UPDATE_FAILED_FLAG), UPDATE_FAILED_FLAG] });
          app.exit(0);
        },
        // Stop the service first so the before-quit handler doesn't hold up the installer's quit and relaunch.
        beforeInstall: async () => {
          quitting = true;
          clearPowerTimers();
          badge?.dispose();
          updates?.stop();
          await flushDrafts();
          await autofill?.stop();
          await service?.stop().catch((err: unknown) => logger("main").error("service stop failed", { message: String(err) }));
        },
      })
    : null;
  installMenu({ isMac, isDev, send: sendMenu, ...(updates ? { checkForUpdates: () => {
    showWindow();
    updates?.check(true);
  } } : {}) });

  // Open the window immediately so renderer HTML/JS/CSS load in parallel with mail-engine startup.
  const launchLink = process.argv.find(isFlintLink);
  if (launchLink) pendingLinks.push(launchLink);
  ensureWindow = () => { if (!mainWindow) openWindow(dataDir); };
  openWindow(dataDir);
  app.on("activate", showWindow);

  autofill = createDesktopAutofill();
  const result = await bootstrapService({
    platform,
    forceMock: isDev && process.env.FLINT_MOCK === "1",
    create: createFlintService,
    options: { cliPath: bundledCliPath(), extensionDir: bundledExtensionDir(), autofill, ...(BUILT_IN_GOOGLE.clientId ? { googleClient: BUILT_IN_GOOGLE } : {}), microsoftClientId: __FLINT_MICROSOFT_CLIENT_ID__ },
  });
  if (!result.ok) {
    rejectServiceReady(new Error(result.message));
    dialog.showErrorBox("Penfold can't start", `The mail engine failed to load.\n\n${result.message}`);
    quitting = true;
    app.exit(1);
    return;
  }
  service = result.service;
  autofill.attach(service);

  const initialSettings = await service.getSettings();
  let badgeMode: Settings["notifications"]["badge"] = initialSettings.notifications.badge;
  badge = createBadgeUpdater({
    getUnread: async () => badgeCount(badgeMode, service!),
    setBadge: (n) => app.setBadgeCount(n),
  });
  const applySettings = (s: { receipts: { endpoint: string }; inbox: { blockTrackers: boolean }; appearance: { theme: "system" | "dark" | "light" }; updates: { mode: UpdateMode } }): void => {
    const modeChanged = updateMode !== s.updates.mode;
    updateMode = s.updates.mode;
    if (modeChanged) updates?.modeChanged();
    filter.update({ receiptsHost: receiptsHostFromEndpoint(s.receipts.endpoint), blockTrackers: s.inbox.blockTrackers });
    nativeTheme.themeSource = s.appearance.theme;
  };
  applySettings(initialSettings);

  let calendarKey = JSON.stringify(initialSettings.calendar);
  service.subscribe((e) => {
    if (e.type === "calendar") calendarBar.changed();
    if (e.type === "settings") {
      const key = JSON.stringify(e.settings.calendar);
      if (key !== calendarKey) calendarBar.apply(e.settings.calendar);
      calendarKey = key;
      applySettings(e.settings);
      if (e.settings.notifications.badge !== badgeMode) {
        badgeMode = e.settings.notifications.badge;
        badge?.request();
      }
    }
    if (e.type === "mail_changed") badge?.request();
  });
  forwardEvents(service, () => [mainWindow, ...calendarBar.windows()]);
  calendarBar.start(initialSettings.calendar);
  resolveServiceReady(service);
  if (rendererReady) {
    for (const url of pendingLinks.splice(0)) openFlintLink(url);
  }
  badge.request();
  updates?.start();

  if (result.mock) {
    log.warn("running with the mock service");
  } else {
    void applyDefaultReceiptsEndpoint(service, dataDir).catch((err: unknown) =>
      log.warn("could not apply default receipts endpoint", { message: String(err) }),
    );
    // Keep an installed penfold skill in step with this version's command without blocking startup.
    setImmediate(() => {
      if (app.isPackaged) refreshInstalledPaths(dataDir);
      try {
        const changed = refreshSkill(homedir(), app.getVersion(), commandTaken(commandDirs()));
        if (changed) log.info("refreshed the penfold agent skill", { changed });
      } catch (err) {
        log.warn("could not refresh the penfold agent skill", { message: String(err) });
      }
    });
  }

  // Switching apps for a moment changes nothing; staying away lets Penfold do less and hold less.
  app.on("browser-window-focus", () => {
    clearTimeout(awayTimer ?? undefined);
    awayTimer = null;
    if (!quitting) service?.setActive?.(true);
  });
  app.on("browser-window-blur", () => {
    clearTimeout(awayTimer ?? undefined);
    awayTimer = setTimeout(() => {
      awayTimer = null;
      if (!quitting && !BrowserWindow.getFocusedWindow()) service?.setActive?.(false);
    }, AWAY_AFTER_MS);
  });

  // Close idle IMAP sockets cleanly before sleep and debounce wake so Wi-Fi, DNS and Proton Bridge recover first.
  powerMonitor.on("suspend", () => {
    clearPowerTimers();
    service?.suspend?.();
  });
  powerMonitor.on("resume", () => {
    clearPowerTimers();
    resumeTimer = setTimeout(() => {
      resumeTimer = null;
      if (!quitting) service?.resume();
    }, RESUME_DEBOUNCE_MS);
    wakeUpdateTimer = setTimeout(() => {
      wakeUpdateTimer = null;
      if (!quitting) updates?.check(false);
    }, RESUME_UPDATE_DELAY_MS);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  registerFlintScheme();
  app.on("second-instance", (_e, argv) => {
    focusWindow(mainWindow);
    const mailto = argv.find((a) => a.toLowerCase().startsWith("mailto:"));
    if (mailto) composeTo(mailto);
    const link = argv.find(isFlintLink);
    if (link) openFlintLink(link);
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (isFlintLink(url)) openFlintLink(url);
    else composeTo(url);
  });
  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });
  app.on("before-quit", (event) => {
    clearPowerTimers();
    badge?.dispose();
    updates?.stop();
    if (quitting || !service) return;
    event.preventDefault();
    quitting = true;
    const running = service;
    flushDrafts()
      .then(() => autofill?.stop())
      .then(() => running.stop())
      .catch((err: unknown) => logger("main").error("service stop failed", { message: String(err) }))
      .finally(() => app.quit());
  });
  void app.whenReady().then(() => {
    app.setName("Penfold");
    return main();
  }).catch((err: unknown) => {
    dialog.showErrorBox("Penfold can't start", err instanceof Error ? err.message : String(err));
    app.exit(1);
  });
}
