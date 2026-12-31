import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { UpdateSnapshot } from "../preload/update-status";
import { createUpdateController, type UpdateMode, type UpdaterLike } from "./updater";

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(over: Partial<Parameters<typeof createUpdateController>[0]> = {}, result: () => Promise<unknown> = async () => null) {
  const events = new EventEmitter();
  const updater = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checkForUpdates: vi.fn(result),
    quitAndInstall: vi.fn(),
    on: (e: string, cb: (arg: never) => void) => events.on(e, cb as (...args: unknown[]) => void),
  } satisfies UpdaterLike;
  const seen: UpdateSnapshot[] = [];
  const announce = vi.fn();
  const c = createUpdateController({ updater, currentVersion: "0.1.0", onStatus: (s) => seen.push(s), announce, ...over });
  return { updater, c, seen, announce, emit: (e: string, arg?: unknown) => events.emit(e, arg), phases: () => seen.map((s) => s.phase) };
}

describe("createUpdateController", () => {
  it("downloads automatically and installs on quit", () => {
    const { updater } = setup();
    expect(updater).toMatchObject({ autoDownload: true, autoInstallOnAppQuit: true });
  });

  it("shows a background update from the first byte to ready", () => {
    const t = setup();
    t.c.check(false);
    expect(t.seen).toEqual([]);
    t.emit("update-available", { version: "0.2.0" });
    t.emit("download-progress", { percent: 40.4, transferred: 40, total: 99 });
    expect(t.c.status()).toEqual({ phase: "downloading", version: "0.2.0", percent: 40.4, transferred: 40, total: 99, asked: 0 });
    t.emit("update-downloaded", { version: "0.2.0" });
    expect(t.c.status()).toMatchObject({ phase: "ready", version: "0.2.0" });
    expect(t.announce).toHaveBeenCalledWith("0.2.0");
    expect(t.updater.quitAndInstall).not.toHaveBeenCalled();
  });

  it("stays quiet on a background check with no update or no network", () => {
    const t = setup();
    t.c.check(false);
    t.emit("update-not-available");
    t.emit("error", new Error("getaddrinfo ENOTFOUND api.github.com"));
    expect(t.seen).toEqual([]);
  });

  it("reports every outcome of a check the user started", () => {
    const t = setup();
    t.c.check(true);
    t.emit("update-not-available");
    expect(t.seen).toEqual([{ phase: "checking", asked: 1 }, { phase: "current", version: "0.1.0", asked: 1 }]);
    t.c.check(true);
    t.emit("error", new Error("net::ERR_INTERNET_DISCONNECTED"));
    expect(t.c.status()).toEqual({ phase: "error", message: "Penfold couldn't reach GitHub. Check your connection and try again.", asked: 2 });
  });

  it("says so when a download it was showing fails", () => {
    const t = setup();
    t.emit("update-available", { version: "0.2.0" });
    t.emit("error", new Error("sha512 checksum mismatch\nstack"));
    expect(t.c.status()).toMatchObject({ phase: "error", message: "sha512 checksum mismatch" });
  });

  it("lets the app shut down before handing over to the installer, once", async () => {
    const order: string[] = [];
    const t = setup({ beforeInstall: async () => { order.push("stop"); } });
    t.updater.quitAndInstall.mockImplementation(() => { order.push("install"); });
    await t.c.install();
    expect(order).toEqual([]);
    t.emit("update-downloaded", { version: "0.2.0" });
    await Promise.all([t.c.install(), t.c.install()]);
    expect(order).toEqual(["stop", "install"]);
    expect(t.c.status().phase).toBe("installing");
  });

  it("starts the app again when the installer gives up after the service has stopped", async () => {
    const installFailed = vi.fn();
    const t = setup({ installFailed });
    t.emit("update-downloaded", { version: "0.2.0" });
    await t.c.install();
    t.emit("error", new Error("code signature did not pass validation"));
    t.emit("error", new Error("again"));
    expect(installFailed).toHaveBeenCalledOnce();
    t.c.stop();
    expect(setup({ problem: "No luck." }).c.status()).toMatchObject({ phase: "error", message: "No luck." });
  });

  it("takes back a ready update macOS turns down, but not for a failed hourly check", async () => {
    let fail!: (e: Error) => void;
    const t = setup({}, () => new Promise((_, reject) => (fail = reject)));
    t.emit("update-downloaded", { version: "0.2.0" });
    t.c.check(false);
    t.emit("error", new Error("offline"));
    fail(new Error("offline"));
    await flush();
    expect(t.c.status().phase).toBe("ready");
    t.emit("error", new Error("code signature did not pass validation"));
    expect(t.c.status().phase).toBe("error");
  });

  it("leaves a waiting update's card alone on the hourly check, and brings it back when the user asks", () => {
    const t = setup();
    t.emit("update-downloaded", { version: "0.2.0" });
    t.emit("update-available", { version: "0.2.0" });
    t.emit("download-progress", { percent: 1, transferred: 1, total: 100 });
    t.emit("update-downloaded", { version: "0.2.0" });
    expect(t.phases()).toEqual(["ready"]);
    expect(t.announce).toHaveBeenCalledOnce();
    t.c.check(true);
    expect(t.c.status()).toEqual({ phase: "ready", version: "0.2.0", asked: 1 });
    expect(t.updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it("moves on to a newer version than the one waiting", () => {
    const t = setup();
    t.emit("update-downloaded", { version: "0.2.0" });
    t.emit("update-available", { version: "0.3.0" });
    expect(t.c.status()).toMatchObject({ phase: "downloading", version: "0.3.0" });
  });

  it("does not start a second check while one runs or a version downloads", async () => {
    let finish!: () => void;
    const t = setup({}, () => new Promise<void>((r) => (finish = r)));
    t.c.check(false);
    t.c.check(true);
    expect(t.updater.checkForUpdates).toHaveBeenCalledOnce();
    t.emit("update-available", { version: "0.2.0" });
    finish();
    await flush();
    t.c.check(true);
    expect(t.updater.checkForUpdates).toHaveBeenCalledOnce();
    expect(t.c.status()).toMatchObject({ phase: "downloading", asked: 2 });
  });

  it("skips background checks in manual mode but checks when asked", () => {
    const t = setup({ getMode: () => "manual" });
    t.c.check(false);
    expect(t.updater.checkForUpdates).not.toHaveBeenCalled();
    t.c.check(true);
    expect(t.updater.checkForUpdates).toHaveBeenCalledOnce();
  });

  it("restarts into the update without asking in restart mode, only once", async () => {
    const order: string[] = [];
    const t = setup({ getMode: () => "restart", restarting: (v) => order.push(`notice ${v}`), beforeInstall: async () => { order.push("stop"); } });
    t.updater.quitAndInstall.mockImplementation(() => { order.push("install"); });
    t.emit("update-downloaded", { version: "0.2.0" });
    t.emit("update-downloaded", { version: "0.2.0" });
    await flush();
    expect(order).toEqual(["notice 0.2.0", "stop", "install"]);
    expect(t.announce).not.toHaveBeenCalled();
  });

  it("restarts when switched to restart mode, but only with an update waiting", async () => {
    let m: UpdateMode = "ask";
    const t = setup({ getMode: () => m });
    m = "restart";
    t.c.modeChanged();
    await flush();
    expect(t.updater.quitAndInstall).not.toHaveBeenCalled();
    m = "ask";
    t.emit("update-downloaded", { version: "0.2.0" });
    m = "restart";
    t.c.modeChanged();
    await flush();
    expect(t.updater.quitAndInstall).toHaveBeenCalledOnce();
  });
});
