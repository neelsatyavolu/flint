import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiTask, FlintEvent } from "@flint/core";

const hoisted = vi.hoisted(() => ({ listeners: new Set<(e: FlintEvent) => void>(), aiRun: vi.fn() }));
vi.mock("../../lib/api", () => ({
  flint: { subscribe: (l: (e: FlintEvent) => void) => { hoisted.listeners.add(l); return () => hoisted.listeners.delete(l); }, aiRun: (t: AiTask) => hoisted.aiRun(t), aiCancel: () => Promise.resolve() },
}));

import { AUTO_CHARS, parseParts, retryTranslation, startTranslation, stopTranslation, translateRest, translationStore, wantPart } from "./translation";

const emit = (chunk: object) => [...hoisted.listeners].forEach((l) => l({ type: "ai", chunk } as FlintEvent));
const parts = (call: number) => (hoisted.aiRun.mock.calls[call]![0] as { parts: string[] }).parts;

beforeEach(() => {
  vi.useFakeTimers();
  let n = 0;
  hoisted.aiRun.mockReset().mockImplementation(() => Promise.resolve({ runId: `r${++n}` }));
});
afterEach(async () => { stopTranslation(); await vi.advanceTimersByTimeAsync(0); vi.useRealTimers(); });

describe("translation", () => {
  it("reads finished parts from a stream", () => {
    expect([...parseParts("[[1]] One\n[[2]] Two\nlines\n[[3]] Th", false)]).toEqual([[1, "One"], [2, "Two\nlines"]]);
    expect(parseParts("[[1]] One\n[[2]] Two", true).get(2)).toBe("Two");
  });

  it("sends what a conversation asks for in one run, and answers piece by piece", async () => {
    startTranslation(1, "English");
    const got: (string | null)[] = [];
    wantPart("a1", (t) => got.push(t));
    wantPart("b1", (t) => got.push(t));
    await vi.advanceTimersByTimeAsync(50);
    expect(hoisted.aiRun).toHaveBeenCalledTimes(1);
    expect(parts(0)).toEqual(["a1", "b1"]);
    emit({ runId: "r1", type: "text", text: "[[1]] A\n[[2]] B" });
    expect(got).toEqual(["A"]);
    expect(translationStore.getState().pending).toBe(1);
    emit({ runId: "r1", type: "done", text: "[[1]] A\n[[2]] B" });
    expect(got).toEqual(["A", "B"]);
    expect(translationStore.getState()).toMatchObject({ pending: 0, failed: false });
  });

  it("answers known pieces at once, without another run", async () => {
    startTranslation(1, "English");
    wantPart("a2", () => undefined);
    await vi.advanceTimersByTimeAsync(50);
    emit({ runId: "r1", type: "done", text: "[[1]] A" });
    startTranslation(2, "English");
    let got: string | null = null;
    wantPart("a2", (t) => { got = t; });
    expect(got).toBe("A");
    startTranslation(2, "French");
    got = null;
    wantPart("a2", (t) => { got = t; });
    expect(got).toBeNull();
  });

  it("counts an answer that lost its markers as failed, and asks for it again", async () => {
    startTranslation(1, "English");
    const got: (string | null)[] = [];
    wantPart("m <1>x</1>", (t) => got.push(t));
    await vi.advanceTimersByTimeAsync(50);
    emit({ runId: "r1", type: "done", text: "[[1]] M x" });
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual([null]);
    expect(translationStore.getState().failed).toBe(true);
    wantPart("m <1>x</1>", (t) => got.push(t));
    await vi.advanceTimersByTimeAsync(50);
    expect(hoisted.aiRun).toHaveBeenCalledTimes(2);
  });

  it("stops a translation nobody asked for at a limit, and goes on when asked", async () => {
    startTranslation(1, "English", true);
    const part = (c: string) => c.repeat(AUTO_CHARS * 0.3);
    const got: (string | null)[] = [];
    for (const c of ["p", "q", "r", "s"]) wantPart(part(c), (t) => got.push(t));
    expect(got).toEqual([null]);
    expect(translationStore.getState().held).toBe(true);
    translateRest();
    wantPart(part("s"), (t) => got.push(t));
    expect(got).toEqual([null]);
    expect(translationStore.getState()).toMatchObject({ held: false, pending: 4 });
  });

  it("says so when a run fails, and clears that on retry", async () => {
    hoisted.aiRun.mockRejectedValueOnce(new Error("offline"));
    startTranslation(1, "English");
    const got: (string | null)[] = [];
    wantPart("a3", (t) => got.push(t));
    await vi.advanceTimersByTimeAsync(50);
    expect(got).toEqual([null]);
    expect(translationStore.getState()).toMatchObject({ failed: true, pending: 0 });
    retryTranslation();
    expect(translationStore.getState()).toMatchObject({ failed: false, attempt: 1 });
  });

  it("drops what is still waiting when the conversation closes", async () => {
    startTranslation(1, "English");
    const reply = vi.fn();
    wantPart("a4", reply);
    stopTranslation();
    await vi.advanceTimersByTimeAsync(50);
    expect(hoisted.aiRun).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it("splits long mail over several runs, at most three at a time", async () => {
    startTranslation(1, "English");
    for (let i = 0; i < 170; i++) wantPart(`p${i}`, () => undefined);
    await vi.advanceTimersByTimeAsync(50);
    expect(hoisted.aiRun).toHaveBeenCalledTimes(3);
    expect(parts(0)).toHaveLength(40);
  });
});
