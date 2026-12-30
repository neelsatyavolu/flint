import type { Settings } from "@flint/core";

export const LABEL_ROW_HEIGHT = 32;

/** Thread row height from density and preview lines. One preview line shares the subject's line; two get their own. */
export function rowHeight(density: Settings["appearance"]["density"], previewLines: Settings["appearance"]["previewLines"]): number {
  if (density === "compact") return 52;
  return previewLines === 2 ? 84 : 64;
}
