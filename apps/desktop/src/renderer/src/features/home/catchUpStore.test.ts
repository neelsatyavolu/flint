import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlintError } from "@flint/core/types";
import type { AiChunk, FlintApi, FlintEvent } from "@flint/core";
import { AUTO_KEY, createCatchUp, dueAt, EVERY_MS, HIDDEN_GAP_MS, MAX_WAIT_MS, MIN_GAP_MS, parseStored, RETRY_MS, SETTLE_MS, STORED_KEY, waitMs } from "./catchUpStore";

/** An AiChunk without its runId (Omit on the union would collapse it). */
type ChunkBody = AiChunk extends infer C ? (C extends AiChunk ? Omit<C, "runId"> : never) : never;

const T0 = new Date(2026, 9, 25, 14, 0).getTime();
const HOUR = 60 * 60 * 1000;

function fakeApi(opts: { connected?: boolean; enabled?: boolean; fail?: boolean } = {}) {
  let listener: ((e: FlintEvent) => void) | null = null;
  let n = 0;
  const api = {
    aiStatus: vi.fn(async () => ({ connected: opts.connected ?? true, enabled: opts.enabled ?? true, provider: "codex", model: null, models: [] })),
    aiRun: vi.fn(async () => {
      if (opts.fail) throw new FlintError("network", "The AI provider didn't answer.");
      return { runId: `r${++n}` };
    }),
    subscribe: (l: (e: FlintEvent) => void) => { listener = l; return () => { listener = null; }; },
  };
  const emit = (chunk: ChunkBody, runId = `r${n}`) => listener?.({ type: "ai", chunk: { ...chunk, runId } as AiChunk });
  const finish = (text = "- Maria asks about lunch. [1]") => {
    emit({ type: "text", text });
    emit({ type: "citations", threads: [{ threadId: 7, subject: "Lunch" }] });
    emit({ type: "done", text });
  };
  const mail = () => listener?.({ type: "mail_changed", accountId: "a1", threadIds: [1] } as FlintEvent);
  return { api: api as unknown as FlintApi, raw: api, emit, finish, mail, setOpts: (o: typeof opts) => Object.assign(opts, o) };
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe("dueAt and waitMs", () => {
  const base = { result: null, changedAt: 0, failures: 0, failedAt: 0 };
  const result = { text: "x", citations: [], at: T0 };
  it("is due at once without a brief or with yesterday's, otherwise 3 hours after the last", () => {
    expect(dueAt(base, T0, true)).toBe(0);
    expect(dueAt({ ...base, result }, T0 + 24 * HOUR, true)).toBe(0);
    expect(dueAt({ ...base, result }, T0, true)).toBe(T0 + EVERY_MS);
  });
  it("comes sooner when mail changed, but not in the middle of a burst or right after the last one", () => {
    expect(dueAt({ ...base, result, changedAt: T0 + 1000 }, T0, true)).toBe(T0 + MIN_GAP_MS);
    expect(dueAt({ ...base, result, changedAt: T0 + 1000 }, T0, false)).toBe(T0 + HIDDEN_GAP_MS);
    expect(dueAt({ ...base, result, changedAt: T0 + HOUR }, T0, true)).toBe(T0 + HOUR + SETTLE_MS);
  });
  it("retries once after 15 minutes, then waits for the next slot", () => {
    expect(dueAt({ ...base, failures: 1, failedAt: T0 }, T0, true)).toBe(T0 + RETRY_MS);
    expect(dueAt({ ...base, failures: 2, failedAt: T0 }, T0, true)).toBe(T0 + EVERY_MS);
  });
  it("never waits more than an hour", () => {
    expect(waitMs(T0 + EVERY_MS, T0)).toBe(MAX_WAIT_MS);
    expect(waitMs(T0 + 1000, T0)).toBe(1000);
    expect(waitMs(T0 - 1000, T0)).toBe(0);
  });
});

describe("parseStored", () => {
  it("reads a saved result and rejects junk", () => {
    expect(parseStored(JSON.stringify({ text: "hi", citations: [{ threadId: 1, subject: "s" }], at: 5 }))).toEqual({ text: "hi", citations: [{ threadId: 1, subject: "s" }], at: 5 });
    expect(parseStored("{bad")).toBeNull();
    expect(parseStored(JSON.stringify({ text: "", citations: [], at: 1 }))).toBeNull();
    expect(parseStored(null)).toBeNull();
  });
});

describe("createCatchUp", () => {
  it("runs at start when nothing is saved, collects chunks and citations, and persists the result", async () => {
    const f = fakeApi();
    const c = createCatchUp({ api: f.api });
    const stop = c.start();
    await flush();
    expect(f.raw.aiRun).toHaveBeenCalledWith({ kind: "digest" });
    expect(c.store.getState().status).toBe("running");
    f.finish();
    const s = c.store.getState();
    expect(s.status).toBe("ready");
    expect(s.result).toEqual({ text: "- Maria asks about lunch. [1]", citations: [{ threadId: 7, subject: "Lunch" }], at: T0 });
    expect(parseStored(window.localStorage.getItem(STORED_KEY))?.at).toBe(T0);
    stop();
  });

  it("shows the saved brief at once and brings it up to date after a start", async () => {
    window.localStorage.setItem(STORED_KEY, JSON.stringify({ text: "- old [1]", citations: [], at: T0 - HOUR }));
    const f = fakeApi();
    const c = createCatchUp({ api: f.api });
    expect(c.store.getState()).toMatchObject({ status: "ready", result: { text: "- old [1]" } });
    const stop = c.start();
    await flush();
    expect(f.raw.aiRun).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(1);
    stop();
  });

  it("runs again after mail changes, keeping the old brief on screen meanwhile", async () => {
    const f = fakeApi();
    const c = createCatchUp({ api: f.api, onHome: () => true });
    const stop = c.start();
    await flush();
    f.finish();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(1);
    f.mail();
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 5000);
    f.mail();
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1000);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(2);
    expect(c.store.getState()).toMatchObject({ status: "running", manual: false, result: { text: "- Maria asks about lunch. [1]" } });
    // Mail that changes while it is being written counts for the next one.
    f.mail();
    f.finish("- new [1]");
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(3);
    stop();
  });

  it("runs every 3 hours when nothing arrives", async () => {
    const f = fakeApi();
    const c = createCatchUp({ api: f.api });
    const stop = c.start();
    await flush();
    f.finish();
    await vi.advanceTimersByTimeAsync(EVERY_MS - 1000);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(2);
    stop();
  });

  it("does not start a run when auto is switched off while a check is in flight", async () => {
    window.localStorage.setItem(STORED_KEY, JSON.stringify({ text: "- old [1]", citations: [], at: T0 - EVERY_MS }));
    const f = fakeApi();
    const status = { connected: true, enabled: true, provider: "codex", model: null, models: [] };
    let answer: (v: typeof status) => void = () => {};
    f.raw.aiStatus.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const c = createCatchUp({ api: f.api });
    const stop = c.start();
    await flush();
    c.setAuto(false);
    answer(status);
    await flush();
    expect(f.raw.aiRun).not.toHaveBeenCalled();
    stop();
  });

  it("does nothing when +AI is off or auto is switched off", async () => {
    const off = fakeApi({ enabled: false });
    const a = createCatchUp({ api: off.api });
    const stopA = a.start();
    await flush();
    expect(off.raw.aiRun).not.toHaveBeenCalled();
    stopA();

    window.localStorage.setItem(AUTO_KEY, "0");
    const f = fakeApi();
    const b = createCatchUp({ api: f.api });
    expect(b.store.getState().auto).toBe(false);
    const stopB = b.start();
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(f.raw.aiRun).not.toHaveBeenCalled();
    b.setAuto(true);
    await flush();
    expect(f.raw.aiRun).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(AUTO_KEY)).toBe("1");
    stopB();
  });

  it("retries a failed automatic run once after 15 minutes, then waits 3 hours", async () => {
    const f = fakeApi({ fail: true });
    const c = createCatchUp({ api: f.api });
    const stop = c.start();
    await flush();
    expect(c.store.getState()).toMatchObject({ status: "error", failures: 1, error: "The AI provider didn't answer." });
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1000);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(2);
    expect(c.store.getState().failures).toBe(2);
    await vi.advanceTimersByTimeAsync(EVERY_MS - 1000);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(2);
    f.setOpts({ fail: false });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.raw.aiRun).toHaveBeenCalledTimes(3);
    f.finish();
    expect(c.store.getState()).toMatchObject({ status: "ready", failures: 0 });
    stop();
  });

  it("marks a not-connected failure without counting it as a retryable error", async () => {
    const f = fakeApi();
    f.raw.aiRun.mockRejectedValueOnce(new FlintError("ai_not_connected", "Connect ChatGPT or Grok in Settings → +AI"));
    const c = createCatchUp({ api: f.api });
    await c.refresh();
    expect(c.store.getState()).toMatchObject({ status: "not_connected", failures: 0 });
  });

  it("keeps the previous result while a manual refresh streams, and ignores a second refresh", async () => {
    window.localStorage.setItem(STORED_KEY, JSON.stringify({ text: "- old [1]", citations: [], at: T0 - HOUR }));
    const f = fakeApi();
    const c = createCatchUp({ api: f.api });
    const stop = c.start();
    await c.refresh();
    await c.refresh();
    expect(f.raw.aiRun).toHaveBeenCalledTimes(1);
    f.emit({ type: "text", text: "- new" });
    expect(c.store.getState()).toMatchObject({ status: "running", result: { text: "- old [1]" }, run: { text: "- new" } });
    f.finish("- new [1]");
    expect(c.store.getState().result?.text).toBe("- new [1]");
    stop();
  });
});
