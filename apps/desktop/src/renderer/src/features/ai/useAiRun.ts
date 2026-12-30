import { useCallback, useEffect, useReducer, useRef, useSyncExternalStore } from "react";
import { FlintError } from "@flint/core/types";
import type { AiStatus, AiTask } from "@flint/core";
import { flint } from "../../lib/api";
import { useFlintEvent } from "../../lib/hooks";
import { idleRun, isBusy, runReducer, type RunState } from "./aiRun";

const messageOf = (err: unknown): string =>
  err instanceof Error && err.message ? err.message : "The AI request failed. Try again.";

/** One streamed AI run at a time. Chunks arrive as 'ai' events; the reducer sorts out ordering. */
export function useAiRun(): { state: RunState; start: (task: AiTask) => Promise<void>; cancel: () => void; reset: () => void } {
  const [state, dispatch] = useReducer(runReducer, idleRun);
  const stateRef = useRef(state);
  stateRef.current = state;
  const seq = useRef(0);

  useFlintEvent("ai", (e) => dispatch({ type: "chunk", chunk: e.chunk }));

  const cancel = useCallback(() => {
    seq.current++;
    const { runId } = stateRef.current;
    if (runId && isBusy(stateRef.current)) void flint.aiCancel(runId).catch(() => undefined);
    dispatch({ type: "cancel" });
  }, []);

  const start = useCallback(async (task: AiTask) => {
    const mine = ++seq.current;
    dispatch({ type: "start" });
    try {
      const { runId } = await flint.aiRun(task);
      if (mine !== seq.current) {
        void flint.aiCancel(runId).catch(() => undefined);
        return;
      }
      dispatch({ type: "started", runId });
    } catch (err) {
      if (mine === seq.current) dispatch({ type: "failed", message: messageOf(err), notConnected: err instanceof FlintError && err.code === "ai_not_connected" });
    }
  }, []);

  const reset = useCallback(() => {
    seq.current++;
    dispatch({ type: "reset" });
  }, []);

  useEffect(() => () => {
    seq.current++;
    const { runId } = stateRef.current;
    if (runId && isBusy(stateRef.current)) void flint.aiCancel(runId).catch(() => undefined);
  }, []);

  return { state, start, cancel, reset };
}

export type AiAvailability = { status: AiStatus | undefined; loading: boolean; connected: boolean; enabled: boolean; ready: boolean };

const INITIAL_AVAILABILITY: AiAvailability = { status: undefined, loading: true, connected: false, enabled: false, ready: false };
let availabilitySnapshot: AiAvailability = INITIAL_AVAILABILITY;
const availabilityListeners = new Set<() => void>();
let availabilityUnsub: (() => void) | null = null;
let availabilitySeq = 0;

function emitAvailability(next: AiAvailability): void {
  if (
    availabilitySnapshot.loading === next.loading &&
    availabilitySnapshot.connected === next.connected &&
    availabilitySnapshot.enabled === next.enabled &&
    availabilitySnapshot.ready === next.ready &&
    availabilitySnapshot.status?.provider === next.status?.provider &&
    availabilitySnapshot.status?.model === next.status?.model
  ) {
    return;
  }
  availabilitySnapshot = next;
  for (const fn of [...availabilityListeners]) fn();
}

function fetchAvailability(): void {
  const seq = ++availabilitySeq;
  flint.aiStatus().then(
    (status) => {
      if (seq !== availabilitySeq || availabilityListeners.size === 0) return;
      const connected = status?.connected === true;
      const enabled = status?.enabled === true;
      emitAvailability({ status, loading: false, connected, enabled, ready: connected && enabled });
    },
    () => {
      if (seq !== availabilitySeq || availabilityListeners.size === 0) return;
      emitAvailability({ status: availabilitySnapshot.status, loading: false, connected: false, enabled: false, ready: false });
    },
  );
}

function subscribeAvailability(onChange: () => void): () => void {
  const first = availabilityListeners.size === 0;
  availabilityListeners.add(onChange);
  if (first) {
    availabilitySnapshot = INITIAL_AVAILABILITY;
    availabilityUnsub = flint.subscribe((e) => {
      if (e.type === "settings") fetchAvailability();
    });
    fetchAvailability();
  }
  return () => {
    availabilityListeners.delete(onChange);
    if (availabilityListeners.size === 0) {
      availabilitySeq++;
      availabilityUnsub?.();
      availabilityUnsub = null;
      availabilitySnapshot = INITIAL_AVAILABILITY;
    }
  };
}

const getAvailabilitySnapshot = (): AiAvailability => availabilitySnapshot;
const getAvailabilityServerSnapshot = (): AiAvailability => INITIAL_AVAILABILITY;

/** Whether AI features should show: a provider is connected and the user hasn't turned AI off. Shared across all consumers. */
export function useAiAvailability(): AiAvailability {
  return useSyncExternalStore(subscribeAvailability, getAvailabilitySnapshot, getAvailabilityServerSnapshot);
}
