/** DESIGN.md --plane-2 for each theme; the window shows it before the renderer paints. */
export const PAGE_DARK = "#171716";
export const PAGE_LIGHT = "#ffffff";

export function planeBackground(dark: boolean): string {
  return dark ? PAGE_DARK : PAGE_LIGHT;
}
