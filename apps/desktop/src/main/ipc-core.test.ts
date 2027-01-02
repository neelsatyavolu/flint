// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { FlintError } from "@flint/core/types";
import { createEventCoalescer, claudeDesktopFile, dispatchCall, extensionFolder, isSafeExternalUrl, isTrustedFrameUrl, parseCall, serializeError } from "./ipc-core";

describe("parseCall", () => {
  it("accepts a known method with an args array", () => {
    expect(parseCall("listAccounts", [])).toEqual({ method: "listAccounts", args: [] });
  });
  it("rejects unknown methods, including prototype names and subscribe", () => {
    for (const m of ["nope", "subscribe", "constructor", "__proto__", "", 5, null]) {
      expect(() => parseCall(m, [])).toThrow("Invalid call");
    }
  });
  it("rejects non-array args", () => {
    expect(() => parseCall("listAccounts", {})).toThrow();
    expect(() => parseCall("listAccounts", undefined)).toThrow();
  });
});

describe("serializeError", () => {
  it("keeps FlintError code and message", () => {
    expect(serializeError(new FlintError("not_found", "Thread not found"))).toEqual({ code: "not_found", message: "Thread not found" });
  });
  it("maps plain errors and non-errors to internal", () => {
    expect(serializeError(new Error("boom"))).toEqual({ code: "internal", message: "boom" });
    expect(serializeError("text")).toEqual({ code: "internal", message: "text" });
    expect(serializeError(42).code).toBe("internal");
  });
});

describe("dispatchCall", () => {
  it("returns the value and maps undefined to null", async () => {
    const api = { listAccounts: vi.fn(async () => [1]), removeAccount: vi.fn(async () => undefined) };
    expect(await dispatchCall(api, "listAccounts", [])).toEqual({ ok: true, value: [1] });
    expect(await dispatchCall(api, "removeAccount", ["a"])).toEqual({ ok: true, value: null });
    expect(api.removeAccount).toHaveBeenCalledWith("a");
  });
  it("wraps thrown errors", async () => {
    const api = { getThread: async () => { throw new FlintError("not_found", "Thread not found"); } };
    expect(await dispatchCall(api, "getThread", [1])).toEqual({ ok: false, error: { code: "not_found", message: "Thread not found" } });
  });
  it("rejects unknown methods and methods the service lacks", async () => {
    expect(await dispatchCall({}, "evil", [])).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await dispatchCall({}, "listAccounts", [])).toMatchObject({ ok: false, error: { code: "invalid" } });
  });
});

describe("isTrustedFrameUrl", () => {
  it("matches only the app origin", () => {
    expect(isTrustedFrameUrl("app://flint/index.html", "app://flint")).toBe(true);
    expect(isTrustedFrameUrl("app://evil/index.html", "app://flint")).toBe(false);
    expect(isTrustedFrameUrl("about:srcdoc", "app://flint")).toBe(false);
    expect(isTrustedFrameUrl("not a url", "app://flint")).toBe(false);
    expect(isTrustedFrameUrl(undefined, "app://flint")).toBe(false);
  });
});

describe("isSafeExternalUrl", () => {
  it("allows http, https and mailto only", () => {
    expect(isSafeExternalUrl("https://example.com/a")).toBe(true);
    expect(isSafeExternalUrl("http://example.com")).toBe(true);
    expect(isSafeExternalUrl("mailto:a@b.co")).toBe(true);
    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("x-apple.systempreferences:")).toBe(false);
    expect(isSafeExternalUrl(12)).toBe(false);
    expect(isSafeExternalUrl("nope")).toBe(false);
  });
});

describe("extensionFolder", () => {
  it("joins only the two known browser families onto the bundled folder", () => {
    expect(extensionFolder("/r/browser-extension", "chromium")).toBe("/r/browser-extension/chromium");
    expect(extensionFolder("/r/browser-extension", "firefox")).toBe("/r/browser-extension/firefox");
    expect(extensionFolder("/r/browser-extension", "../../etc")).toBeNull();
    expect(extensionFolder(null, "chromium")).toBeNull();
  });
});

describe("claudeDesktopFile", () => {
  it("names only the two files Penfold ships for Claude Desktop", () => {
    expect(claudeDesktopFile("/r/claude", "extension")).toBe("/r/claude/penfold.mcpb");
    expect(claudeDesktopFile("/r/claude", "skill")).toBe("/r/claude/penfold-skill.zip");
    expect(claudeDesktopFile("/r/claude", "../../etc")).toBeNull();
  });
});

describe("createEventCoalescer", () => {
  it("coalesces mail_changed and sync per account while forwarding other events immediately", () => {
    vi.useFakeTimers();
    const emitted: unknown[] = [];
    const c = createEventCoalescer((e) => emitted.push(e), 60);

    c.push({ type: "toast", level: "info", message: "now" });
    expect(emitted).toHaveLength(1);

    c.push({ type: "mail_changed", accountId: "a1", threadIds: [1, 2] });
    c.push({ type: "mail_changed", accountId: "a1", threadIds: [2, 3] });
    c.push({ type: "mail_changed", accountId: "a2", threadIds: [9] });
    c.push({ type: "mail_changed", accountId: "a2", threadIds: [] });
    c.push({ type: "mail_changed", accountId: "a2", threadIds: [10] });
    c.push({ type: "sync", status: { accountId: "a1", state: "syncing", progress: { done: 1, total: 10 } } });
    c.push({ type: "sync", status: { accountId: "a1", state: "idle" } });

    expect(emitted).toHaveLength(1);
    vi.advanceTimersByTime(60);
    expect(emitted).toEqual([
      { type: "toast", level: "info", message: "now" },
      { type: "sync", status: { accountId: "a1", state: "idle" } },
      { type: "mail_changed", accountId: "a1", threadIds: [1, 2, 3] },
      { type: "mail_changed", accountId: "a2", threadIds: [] },
    ]);

    c.push({ type: "mail_changed", accountId: "a1", threadIds: [5] });
    c.dispose();
    vi.advanceTimersByTime(100);
    expect(emitted).toHaveLength(4);
    vi.useRealTimers();
  });
});
