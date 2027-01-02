import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "@flint/core/log";
import type { FlintService } from "@flint/core/service/index";
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { CHANNELS } from "../preload/channels";
import { claudeDesktopFile, createEventCoalescer, createOriginMatcher, dispatchCall, extensionFolder, isSafeExternalUrl, serializeError, type CallResult } from "./ipc-core";
import { app, shell } from "electron";
import { registerPairingIpc } from "./pairing-ipc";
import type { UpdateController } from "./updater";
import type { SecretStore } from "@flint/core/platform";

const log = logger("ipc");

export type IpcDeps = {
  getWindow: () => BrowserWindow | null;
  /** Penfold's other windows that may call: the menu bar panel and the meeting alert. */
  getPanels: () => BrowserWindow[];
  getService: () => FlintService | null;
  /** Null in builds that do not update themselves. */
  getUpdates: () => UpdateController | null;
  /** Optional startup promise; IPC calls wait for it instead of failing while the service boots. */
  serviceReady?: Promise<FlintService>;
  appOrigin: string;
  /** Set up iPhone (Settings > Devices). */
  pairing: { dataDir: string; secrets: SecretStore };
};

/** Registers the IPC handlers. Only the top frame of Penfold's own windows may call. */
export function registerIpc(deps: IpcDeps): void {
  const matchesOrigin = createOriginMatcher(deps.appOrigin);
  const trusted = (e: IpcMainInvokeEvent): boolean => {
    const win = deps.getWindow();
    if (![win, ...deps.getPanels()].some((w) => w && !w.isDestroyed() && e.sender === w.webContents)) return false;
    // A frame inside a page (mail) never calls, even from Penfold's own origin.
    return e.senderFrame?.parent === null && matchesOrigin(e.senderFrame?.url);
  };

  const resolveService = async (): Promise<FlintService | null> => {
    const current = deps.getService();
    if (current) return current;
    if (deps.serviceReady) return deps.serviceReady;
    return null;
  };

  ipcMain.handle(CHANNELS.call, async (e, method: unknown, args: unknown): Promise<CallResult> => {
    if (!trusted(e)) {
      log.warn("rejected call from untrusted sender");
      return { ok: false, error: { code: "permission", message: "Not allowed" } };
    }
    let service: FlintService | null;
    try {
      service = await resolveService();
    } catch (err) {
      return { ok: false, error: serializeError(err) };
    }
    if (!service) return { ok: false, error: { code: "internal", message: "Penfold is still starting" } };
    return dispatchCall(service as unknown as Record<string, (...a: unknown[]) => unknown>, method, args);
  });

  const updates = <T>(run: (u: UpdateController) => T) => (e: IpcMainInvokeEvent): T | null => {
    if (!trusted(e)) throw new Error("Not allowed");
    const controller = deps.getUpdates();
    return controller ? run(controller) : null;
  };
  ipcMain.handle(CHANNELS.updateStatus, updates((u) => u.status()));
  ipcMain.handle(CHANNELS.updateCheck, updates((u) => u.check(true)));
  ipcMain.handle(CHANNELS.updateInstall, updates((u) => u.install()));

  registerPairingIpc({
    ipc: ipcMain,
    trusted,
    getService: deps.getService,
    ...deps.pairing,
    send: (event) => {
      const win = deps.getWindow();
      if (win && !win.isDestroyed()) win.webContents.send(CHANNELS.pairingEvent, event);
    },
  });

  ipcMain.handle(CHANNELS.openExternal, async (e, url: unknown): Promise<void> => {
    if (!trusted(e)) throw new Error("Not allowed");
    if (!isSafeExternalUrl(url)) throw new Error("Only http, https and mailto links can be opened.");
    await shell.openExternal(url);
  });

  // Only an installed Penfold may claim email links: macOS could not start a dev build from one.
  ipcMain.handle(CHANNELS.mailLinks, (e): boolean | null => {
    if (!trusted(e)) throw new Error("Not allowed");
    return app.isPackaged ? app.isDefaultProtocolClient("mailto") : null;
  });
  ipcMain.handle(CHANNELS.mailLinksTake, (e): void => {
    if (!trusted(e)) throw new Error("Not allowed");
    if (!app.isPackaged || !app.setAsDefaultProtocolClient("mailto")) throw new Error("macOS didn't change it. Choose Penfold in Mail, Settings, General, Default email reader.");
  });

  // The renderer names only the browser family; the folder comes from the service, never from the renderer.
  ipcMain.handle(CHANNELS.revealExtension, async (e, family: unknown): Promise<void> => {
    if (!trusted(e)) throw new Error("Not allowed");
    const service = await resolveService();
    const status = await service?.browserHelperStatus();
    const folder = extensionFolder(status?.extensionDir ?? null, family);
    if (!folder) throw new Error("This build of Penfold doesn't include the browser extension.");
    shell.showItemInFolder(folder);
  });

  ipcMain.handle(CHANNELS.claudeDesktop, async (e, what: unknown): Promise<void> => {
    if (!trusted(e)) throw new Error("Not allowed");
    const dir = app.isPackaged ? join(process.resourcesPath, "claude") : fileURLToPath(new URL("../../../claude-desktop/dist", import.meta.url));
    const file = claudeDesktopFile(dir, what);
    if (!file || !existsSync(file)) throw new Error("This build of Penfold doesn't include the Claude Desktop files.");
    if (what === "skill") shell.showItemInFolder(file);
    else if (await shell.openPath(file)) throw new Error("Claude Desktop didn't open. Install it from claude.com/download, then try again.");
  });
}

/** Forwards service events to the renderer, coalescing high-frequency sync and mail_changed bursts. Returns the unsubscribe function. */
export function forwardEvents(service: FlintService, getWindows: () => (BrowserWindow | null)[]): () => void {
  const coalescer = createEventCoalescer((event) => {
    for (const win of getWindows()) if (win && !win.isDestroyed()) win.webContents.send(CHANNELS.event, event);
  });
  const unsub = service.subscribe((event) => coalescer.push(event));
  return () => {
    unsub();
    coalescer.dispose();
  };
}
