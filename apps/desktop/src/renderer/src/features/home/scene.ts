import { format, getDayOfYear } from "date-fns";
import { readStored, writeStored } from "../../lib/storage";

export type SceneSlot = "dawn" | "day" | "dusk" | "night";
export type SceneInk = "white" | "black";

export type Scene = {
  id: string;
  slot: SceneSlot;
  /** File name in assets/scenes. */
  file: string;
  /** Bundled asset URL (Vite fingerprints it; served from the app origin). */
  url: string;
  /** CSS object-position: the part of the photo to keep when the pane crops it. */
  focal: string;
  /** Text color for the words over the top of the photo, and for the line at its foot. */
  ink: SceneInk;
  footInk: SceneInk;
  /** How strong a wash of the opposite tone the top needs so those words stay readable (measured on the photo). */
  scrim: number;
  credit: string;
  place: string;
  sourceUrl: string;
};

/** Local hour to slot: dawn 5-9, day 9-17, dusk 17-20, night 20-5. */
export function slotFor(hour: number): SceneSlot {
  if (hour >= 5 && hour < 9) return "dawn";
  if (hour >= 9 && hour < 17) return "day";
  if (hour >= 17 && hour < 20) return "dusk";
  return "night";
}

/**
 * The calendar day a scene belongs to. Hours before 5 AM still count as the previous evening, so the night photo
 * does not change at midnight. Calendar arithmetic (not ms) keeps DST days intact.
 */
export function sceneDay(now: number): Date {
  const d = new Date(now);
  return d.getHours() < 5 ? new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1) : new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * The photo for this moment: the slot's scenes rotate by day of year, shifted by `offset` ("Next photo").
 * Null when no scene fits.
 */
export function pickScene(now: number, scenes: readonly Scene[], offset = 0): Scene | null {
  const slot = slotFor(new Date(now).getHours());
  const pool = scenes.filter((s) => s.slot === slot);
  if (!pool.length) return null;
  const n = pool.length;
  const i = (((getDayOfYear(sceneDay(now)) + offset) % n) + n) % n;
  return pool[i] ?? null;
}

// ---------- Per-device preferences ----------

export type SceneMode = "photo" | "plain";

export const SCENE_MODE_KEY = "flint.homeScene";
export const SCENE_OFFSET_KEY = "flint.homeSceneOffset";

/** What was chosen on this device. Null: the usual, which is plain, with a photo when nothing needs attention. */
export function readSceneMode(): SceneMode | null {
  const stored = readStored(SCENE_MODE_KEY);
  return stored === "photo" || stored === "plain" ? stored : null;
}

export function writeSceneMode(mode: SceneMode): void {
  writeStored(SCENE_MODE_KEY, mode);
}

function dayKey(now: number): string {
  return format(sceneDay(now), "yyyy-MM-dd");
}

/** "Next photo" lasts for the scene day: a stored offset from another day reads as 0. */
export function parseSceneOffset(raw: string | null, now: number): number {
  if (!raw) return 0;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return 0;
    const { day, offset } = parsed as { day?: unknown; offset?: unknown };
    return day === dayKey(now) && typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? offset : 0;
  } catch {
    return 0;
  }
}

export function serializeSceneOffset(offset: number, now: number): string {
  return JSON.stringify({ day: dayKey(now), offset });
}

export function readSceneOffsetRaw(): string | null {
  return readStored(SCENE_OFFSET_KEY);
}

/** "Next photo": stores and returns the bumped offset record. The caller keeps the record, so it works without storage. */
export function bumpSceneOffset(raw: string | null, now: number): string {
  const next = serializeSceneOffset(parseSceneOffset(raw, now) + 1, now);
  writeStored(SCENE_OFFSET_KEY, next);
  return next;
}
