import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

export const MIN_WIDTH = 960;
export const MIN_HEIGHT = 600;
export const DEFAULT_BOUNDS = { width: 1400, height: 900 } as const;

const stateSchema = z.object({
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  width: z.number().int().min(MIN_WIDTH),
  height: z.number().int().min(MIN_HEIGHT),
  maximized: z.boolean().optional(),
  /** Spelled apart from Electron's own `fullscreen` option: the window enters it once shown. */
  fullScreen: z.boolean().optional(),
});

export type WindowState = z.infer<typeof stateSchema>;
export type Rect = { x: number; y: number; width: number; height: number };

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/**
 * Reads saved window state. Falls back to defaults on a missing or corrupt
 * file, and drops the position when it no longer lands on any display.
 */
export function loadWindowState(file: string, workAreas: readonly Rect[]): WindowState {
  let parsed: WindowState | null = null;
  try {
    const result = stateSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    parsed = result.success ? result.data : null;
  } catch {
    parsed = null;
  }
  if (!parsed) return { ...DEFAULT_BOUNDS };
  if (parsed.x === undefined || parsed.y === undefined) return parsed;
  const rect: Rect = { x: parsed.x, y: parsed.y, width: parsed.width, height: parsed.height };
  if (workAreas.some((area) => intersects(rect, area))) return parsed;
  const { x: _x, y: _y, ...rest } = parsed;
  return rest;
}

let asyncWriteSeq = 0;

export function saveWindowState(file: string, state: WindowState): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.sync.tmp`;
  writeFileSync(tmp, JSON.stringify(state), "utf8");
  renameSync(tmp, file);
}

async function saveWindowStateAsync(file: string, state: WindowState, shouldCommit: () => boolean): Promise<void> {
  if (!shouldCommit()) return;
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${++asyncWriteSeq}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(state), "utf8");
    if (!shouldCommit()) {
      await rm(tmp, { force: true }).catch(() => undefined);
      return;
    }
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

export type TrackableWindow = {
  getNormalBounds(): Rect;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  isDestroyed(): boolean;
  on(event: "resize" | "move" | "close" | "closed" | "maximize" | "unmaximize" | "enter-full-screen" | "leave-full-screen", cb: () => void): unknown;
};

/** Persists bounds on resize, move and close (debounced async writes; sync flush on close). */
export function trackWindowState(win: TrackableWindow, file: string, debounceMs = 400): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let writeChain = Promise.resolve();
  let closed = false;

  const snapshot = (): WindowState | null => {
    if (win.isDestroyed()) return null;
    const b = win.getNormalBounds();
    return {
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.max(MIN_WIDTH, Math.round(b.width)),
      height: Math.max(MIN_HEIGHT, Math.round(b.height)),
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen(),
    };
  };

  let saveGen = 0;

  const saveAsync = (): void => {
    clearTimeout(timer ?? undefined);
    timer = null;
    const state = snapshot();
    if (!state || closed) return;
    const gen = ++saveGen;
    writeChain = writeChain.then(() => saveWindowStateAsync(file, state, () => !closed && gen === saveGen)).catch(() => undefined);
  };

  const saveSync = (): void => {
    closed = true;
    clearTimeout(timer ?? undefined);
    timer = null;
    const state = snapshot();
    if (!state) return;
    saveWindowState(file, state);
  };

  const schedule = (): void => {
    clearTimeout(timer ?? undefined);
    timer = setTimeout(saveAsync, debounceMs);
  };
  for (const ev of ["resize", "move", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"] as const) win.on(ev, schedule);
  win.on("close", saveSync);
  win.on("closed", () => {
    closed = true;
    clearTimeout(timer ?? undefined);
    timer = null;
  });
}
