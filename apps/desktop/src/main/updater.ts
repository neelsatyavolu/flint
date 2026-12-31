import { logger } from "@flint/core/log";
import type { UpdateSnapshot, UpdateStatus } from "../preload/update-status";

type UpdaterEvent = "update-available" | "update-not-available" | "download-progress" | "update-downloaded" | "error";

/** The part of electron-updater's AppUpdater that Penfold uses (injected so the flow is testable). */
export type UpdaterLike = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(): void;
  on(event: UpdaterEvent, cb: (arg: never) => void): unknown;
};

export type UpdateController = {
  /** Starts the launch check and the periodic background checks. */
  start(): void;
  /** Checks now. A user-initiated check shows every outcome; a background one shows only a new version. */
  check(userInitiated: boolean): void;
  /** Restarts into the downloaded update. Does nothing when none is ready. */
  install(): Promise<void>;
  status(): UpdateSnapshot;
  /** Call after settings.updates.mode changes: switching to "restart" with an update already downloaded restarts now. */
  modeChanged(): void;
  stop(): void;
};

const FIRST_CHECK_MS = 15_000;
const CHECK_EVERY_MS = 60 * 60 * 1000;
/** The installer takes seconds; after this it is not coming. */
const INSTALL_TIMEOUT_MS = 2 * 60 * 1000;

const describe = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err);
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|net::ERR_/i.test(raw)) return "Penfold couldn't reach GitHub. Check your connection and try again.";
  return raw.split("\n")[0]!.slice(0, 200);
};

export type UpdateMode = "restart" | "auto" | "ask" | "manual";

/**
 * Updates from GitHub Releases. Background checks run on launch and every hour unless the mode is "manual". The window
 * shows a card while a version downloads and when it is ready; it installs on Restart now or on the next quit. In
 * "restart", a downloaded update quits and relaunches Penfold straight away, even mid-session (drafts are flushed first).
 */
export function createUpdateController(deps: {
  updater: UpdaterLike;
  currentVersion: string;
  /** Called on every change, for the window to draw. */
  onStatus: (status: UpdateSnapshot) => void;
  /** Runs before the installer takes over (the app stops its service so nothing blocks the quit). */
  beforeInstall?: () => Promise<void>;
  /** The installer gave up after beforeInstall stopped the app's service. Penfold has to start again to be usable. */
  installFailed?: () => void;
  /** Shown from the start: why the update before this launch did not go in. */
  problem?: string;
  /** settings.updates.mode, read at each decision so a change applies without a restart. */
  getMode?: () => UpdateMode;
  /** An update is ready and waiting. Once per version. */
  announce?: (version: string) => void;
  /** A notice for "restart" mode, shown just before Penfold quits to install. */
  restarting?: (version: string) => void;
}): UpdateController {
  const { updater, currentVersion, onStatus, beforeInstall, announce, restarting } = deps;
  const mode = (): UpdateMode => deps.getMode?.() ?? "ask";
  const log = logger("updates");
  let status: UpdateStatus = deps.problem ? { phase: "error", message: deps.problem } : { phase: "idle" };
  let asked = 0;
  /** The user is waiting for the outcome of this check. */
  let reportNext = false;
  let checking = false;
  let readyVersion: string | null = null;
  let installing = false;
  let timers: ReturnType<typeof setTimeout>[] = [];

  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;

  const snapshot = (): UpdateSnapshot => ({ ...status, asked });
  const set = (next: UpdateStatus): void => {
    status = next;
    onStatus(snapshot());
  };

  const install = async (): Promise<void> => {
    if (installing || !readyVersion) return;
    installing = true;
    set({ phase: "installing", version: readyVersion });
    try {
      await beforeInstall?.();
    } catch (err) {
      log.warn("preparing to install failed", { message: describe(err) });
    }
    timers = [...timers, setTimeout(() => giveUp("the installer did not start"), INSTALL_TIMEOUT_MS)];
    updater.quitAndInstall();
  };

  let gaveUp = false;
  const giveUp = (reason: string): void => {
    if (gaveUp) return;
    gaveUp = true;
    log.error("installing failed", { reason });
    deps.installFailed?.();
  };

  const restartNow = async (version: string): Promise<void> => {
    if (installing) return;
    log.info("restarting to install", { version });
    restarting?.(version);
    await install();
  };

  updater.on("update-available", ((info: { version: string }) => {
    log.info("update available", { version: info.version });
    reportNext = false;
    // The hourly check finds a version that already waits; its card stays as it is.
    if (installing || readyVersion === info.version) return;
    readyVersion = null;
    set({ phase: "downloading", version: info.version, percent: null, transferred: 0, total: 0 });
  }) as (arg: never) => void);

  updater.on("download-progress", ((p: { percent: number; transferred: number; total: number }) => {
    if (status.phase !== "downloading") return;
    set({ ...status, percent: Math.min(100, Math.max(0, p.percent)), transferred: p.transferred, total: p.total });
  }) as (arg: never) => void);

  updater.on("update-not-available", (() => {
    if (!reportNext) return;
    reportNext = false;
    set({ phase: "current", version: currentVersion });
  }) as (arg: never) => void);

  updater.on("update-downloaded", ((info: { version: string }) => {
    log.info("update downloaded", { version: info.version });
    reportNext = false;
    if (installing || readyVersion === info.version) return;
    readyVersion = info.version;
    if (mode() === "restart") return void restartNow(info.version);
    set({ phase: "ready", version: info.version });
    announce?.(info.version);
  }) as (arg: never) => void);

  updater.on("error", ((err: unknown) => {
    log.warn("update failed", { message: describe(err) });
    if (installing) return giveUp(describe(err));
    // macOS checks the download itself after it is reported as ready, and can still turn it down.
    if (readyVersion && !checking) {
      readyVersion = null;
      return set({ phase: "error", message: describe(err) });
    }
    // A failed background check is nobody's business, but a download the user saw start must not just vanish.
    if (!reportNext && status.phase !== "downloading") return;
    reportNext = false;
    set({ phase: "error", message: describe(err) });
  }) as (arg: never) => void);

  const check = (userInitiated: boolean): void => {
    if (installing) return;
    if (userInitiated) {
      asked++;
      if (readyVersion) {
        if (mode() === "restart") void restartNow(readyVersion);
        else set({ phase: "ready", version: readyVersion });
        return;
      }
      if (status.phase === "downloading") return set(status);
      reportNext = true;
      set({ phase: "checking" });
    } else if (mode() === "manual") {
      return;
    }
    // A check while a version downloads would start that download again.
    if (checking || status.phase === "downloading") return;
    checking = true;
    // Failures also arrive as an "error" event, which reports them.
    updater
      .checkForUpdates()
      .catch(() => undefined)
      .finally(() => {
        checking = false;
      });
  };

  return {
    start() {
      for (const t of timers) clearTimeout(t);
      timers = [setTimeout(() => check(false), FIRST_CHECK_MS), setInterval(() => check(false), CHECK_EVERY_MS)];
    },
    check,
    install,
    status: snapshot,
    modeChanged() {
      if (mode() === "restart" && readyVersion) void restartNow(readyVersion);
    },
    stop() {
      for (const t of timers) clearTimeout(t);
      timers = [];
    },
  };
}
