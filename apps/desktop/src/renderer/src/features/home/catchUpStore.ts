import { createStore, useStore, type StoreApi } from "zustand";
import { isSameDay } from "date-fns";
import { z } from "zod";
import { FlintError } from "@flint/core/types";
import type { FlintApi } from "@flint/core";
import { flint } from "../../lib/api";
import { navStore } from "../../state/nav";
import { readStored, writeStored } from "../../lib/storage";
import { idleRun, isBusy, runReducer, type Citation, type RunAction, type RunState } from "../ai/aiRun";

/**
 * The Home brief outside React: one digest run at a time that keeps going when Home unmounts and the last good result
 * kept in localStorage. While +AI is on it keeps itself current: soon after mail changes, at the start of a day, and
 * every 3 hours in between, because what is "coming up" moves even when no mail arrives.
 */

export const STORED_KEY = "flint.catchUp.v2";
export const AUTO_KEY = "flint.catchUp.auto";
export const EVERY_MS = 3 * 60 * 60 * 1000;
export const RETRY_MS = 15 * 60 * 1000;
/** The timer never waits longer than this, so sleep and clock changes can't push a run far past its slot. */
export const MAX_WAIT_MS = 60 * 60 * 1000;
/** Mail comes in bursts, and people archive several in a row: wait for the last one. */
export const SETTLE_MS = 30 * 1000;
/** The least time between two automatic runs, while Home is on screen and otherwise. */
export const MIN_GAP_MS = 5 * 60 * 1000;
export const HIDDEN_GAP_MS = 30 * 60 * 1000;

export type CatchUpResult = { text: string; citations: Citation[]; at: number };
export type CatchUpStatus = "idle" | "running" | "ready" | "error" | "not_connected";

export type CatchUpState = {
  status: CatchUpStatus;
  /** The last good digest. Stays on screen while a new run streams into `run`. */
  result: CatchUpResult | null;
  run: RunState;
  /** The run was asked for by hand, so it shows as it is written. An automatic one replaces the brief when it is done. */
  manual: boolean;
  /** When mail last changed since the brief was started. 0 when it hasn't. */
  changedAt: number;
  error: string | null;
  auto: boolean;
  /** Automatic runs that failed in a row, and when the last one did. */
  failures: number;
  failedAt: number;
};

const storedSchema = z.object({
  text: z.string().min(1),
  citations: z.array(z.object({ threadId: z.number(), subject: z.string(), from: z.object({ name: z.string(), address: z.string() }).optional() })),
  at: z.number(),
});

/** The persisted result, or null when it is missing or malformed. */
export function parseStored(raw: string | null): CatchUpResult | null {
  if (!raw) return null;
  try {
    const parsed = storedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** When the next automatic run is due. In the past: now. */
export function dueAt(s: Pick<CatchUpState, "result" | "changedAt" | "failures" | "failedAt">, now: number, onHome: boolean): number {
  if (s.failures > 0) return s.failedAt + (s.failures === 1 ? RETRY_MS : EVERY_MS);
  if (!s.result || !isSameDay(s.result.at, now)) return 0;
  const usual = s.result.at + EVERY_MS;
  return s.changedAt ? Math.min(usual, Math.max(s.changedAt + SETTLE_MS, s.result.at + (onHome ? MIN_GAP_MS : HIDDEN_GAP_MS))) : usual;
}

export function waitMs(due: number, now: number): number {
  return Math.max(0, Math.min(due - now, MAX_WAIT_MS));
}

const messageOf = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : "The AI request failed.";

export type CatchUp = {
  store: StoreApi<CatchUpState>;
  /** Starts a run now unless one is already going. */
  refresh: (auto?: boolean) => Promise<void>;
  /** Runs if an automatic run is due and allowed, then re-arms the timer. */
  tick: () => Promise<void>;
  setAuto: (on: boolean) => void;
  /** Subscribes to events, focus and wake, and arms the timer. Returns a stop function. */
  start: () => () => void;
};

export function createCatchUp({ api, now = Date.now, onHome = () => false }: { api: FlintApi; now?: () => number; onHome?: () => boolean }): CatchUp {
  const saved = parseStored(readStored(STORED_KEY));
  const store = createStore<CatchUpState>(() => ({
    status: saved ? "ready" : "idle",
    result: saved,
    run: idleRun,
    manual: false,
    // Whatever arrived while Penfold was closed is news to the brief.
    changedAt: saved ? now() : 0,
    error: null,
    auto: readStored(AUTO_KEY) !== "0",
    failures: 0,
    failedAt: 0,
  }));
  let started = false;
  let checking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  let current: { startedAt: number; auto: boolean } = { startedAt: 0, auto: false };

  const persist = () => {
    const { result } = store.getState();
    if (result) writeStored(STORED_KEY, JSON.stringify(result));
  };

  const arm = (ms?: number) => {
    clearTimeout(timer);
    const s = store.getState();
    if (!started || !s.auto) return;
    timer = setTimeout(() => void tick(), ms ?? waitMs(dueAt(s, now(), onHome()), now()));
  };

  const settle = (run: RunState) => {
    const s = store.getState();
    if (run.status === "done" && run.text.trim()) {
      store.setState({ status: "ready", result: { text: run.text, citations: run.citations, at: current.startedAt }, error: null, failures: 0, failedAt: 0 });
      persist();
    } else if (run.notConnected) {
      store.setState({ status: "not_connected", error: run.error });
    } else {
      const failed = current.auto ? { failures: s.failures + 1, failedAt: now() } : {};
      store.setState({ status: "error", error: run.error || "The AI request failed.", ...failed });
    }
    arm();
  };

  const dispatch = (action: RunAction) => {
    const prev = store.getState().run;
    const run = runReducer(prev, action);
    if (run === prev) return;
    store.setState({ run });
    if (isBusy(prev) && !isBusy(run) && (run.status === "done" || run.status === "error")) settle(run);
  };

  async function refresh(auto = false): Promise<void> {
    if (isBusy(store.getState().run)) return;
    const mine = ++seq;
    current = { startedAt: now(), auto };
    clearTimeout(timer);
    store.setState({ status: "running", error: null, manual: !auto, changedAt: 0 });
    dispatch({ type: "start" });
    try {
      const { runId } = await api.aiRun({ kind: "digest" });
      if (mine === seq) dispatch({ type: "started", runId });
    } catch (err) {
      if (mine === seq) dispatch({ type: "failed", message: messageOf(err), notConnected: err instanceof FlintError && err.code === "ai_not_connected" });
    }
  }

  async function tick(): Promise<void> {
    const s = store.getState();
    if (checking || isBusy(s.run) || !s.auto) return;
    if (now() < dueAt(s, now(), onHome())) return arm();
    checking = true;
    try {
      const ai = await api.aiStatus().catch(() => null);
      if (!ai?.connected || !ai.enabled) return arm(MAX_WAIT_MS);
    } finally {
      checking = false;
    }
    // Auto may have been switched off while the checks above were waiting.
    if (!started || !store.getState().auto) return;
    await refresh(true);
  }

  function setAuto(on: boolean): void {
    writeStored(AUTO_KEY, on ? "1" : "0");
    store.setState({ auto: on });
    if (on) void tick();
    else clearTimeout(timer);
  }

  function start(): () => void {
    started = true;
    const off = api.subscribe((e) => {
      if (e.type === "ai") dispatch({ type: "chunk", chunk: e.chunk });
      else if (e.type === "settings") void tick();
      else if (e.type === "mail_changed" || e.type === "new_mail" || e.type === "send") {
        store.setState({ changedAt: now() });
        arm();
      }
    });
    const wake = () => {
      if (document.visibilityState === "visible") void tick();
    };
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    void tick();
    return () => {
      started = false;
      clearTimeout(timer);
      off();
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }

  return { store, refresh, tick, setAuto, start };
}

export const catchUp = createCatchUp({
  api: flint,
  onHome: () => navStore.getState().view === "home" && document.visibilityState === "visible",
});
// HomeView is imported by AppShell, so this runs at app start. Tests drive their own instance.
if (typeof window !== "undefined" && import.meta.env.MODE !== "test") catchUp.start();

export function useCatchUp<T>(selector: (s: CatchUpState) => T): T {
  return useStore(catchUp.store, selector);
}
