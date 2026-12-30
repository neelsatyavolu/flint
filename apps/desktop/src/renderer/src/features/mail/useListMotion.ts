import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_LEAVE, canAnimate, cascade, currentShift, playOut, settle } from "../../lib/motion";

type Layout = { /** The list these rows belong to. */ list: string | null; tops: Map<string, number>; shown: Map<string, HTMLElement> };

/** More rows than this leaving at once is a refresh, not something the user did to a row. */
const MAX_LEAVING = 12;
/** Rows below a gap follow each other up by this much, up to the cap. */
const FOLLOW_MS = 12;
const FOLLOW_MAX_MS = 150;
const CLEAR_MS = 60;
const MAX_TRAVEL = 320;

/**
 * Motion for the virtualized list: a new list comes in row by row; a row that leaves slides away and the rows below
 * close the gap; new mail opens one. Runs only when the rows themselves change, never while scrolling, and moves rows
 * with `translate` so the virtualizer's own `transform` is left alone.
 */
export function useListMotion(canvas: RefObject<HTMLElement | null>, rows: readonly { key: string }[], offsets: readonly number[], list: string | null, { stale, quiet }: { stale: boolean; quiet: boolean }): void {
  const last = useRef<Layout | null>(null);

  const rowsRef = useRef(rows);
  useLayoutEffect(() => {
    const before = last.current;
    // A new list is named, and may regroup the old rows, before its own rows load. Until then nothing has arrived.
    if (before && (stale || rowsRef.current === rows)) return;
    rowsRef.current = rows;
    const tops = new Map(rows.map((r, i) => [r.key, offsets[i] ?? 0]));
    const shown = shownRows(canvas.current);
    const leaving = before && before.list === list ? [...before.shown].filter(([key]) => !tops.has(key)) : [];
    last.current = { list, tops, shown };
    if (!canvas.current || quiet || leaving.length > MAX_LEAVING || !canAnimate()) return;
    if (!before || before.list !== list) {
      cascade([...shown.values()].sort(byTop));
      return;
    }
    for (const [key, el] of leaving) slideAway(canvas.current, el, before.tops.get(key) ?? 0);
    // The row that left clears out before the others reach its place.
    let delay = leaving.length > 0 ? CLEAR_MS : 0;
    for (const [key, el] of [...shown].sort(([, a], [, b]) => byTop(a, b))) {
      const was = before.tops.get(key);
      if (was === undefined) {
        el.animate([{ opacity: 0, translate: "0 -14px" }, { opacity: 1, translate: "0 0" }], { duration: 300, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
        continue;
      }
      // A row lifted from far down the list comes in from just outside its place, not from thousands of pixels away.
      const gap = Math.max(-MAX_TRAVEL, Math.min(was - tops.get(key)!, MAX_TRAVEL));
      const by = gap + currentShift(el).y;
      if (Math.abs(by) >= 1) settle(el, { x: 0, y: by }, { delay });
      delay = Math.min(delay + FOLLOW_MS, FOLLOW_MAX_MS);
    }
  }, [canvas, rows, offsets, list, stale, quiet]);

  // The rows on screen can change by scrolling alone, so keep the elements fresh for whichever change comes next.
  useLayoutEffect(() => {
    if (last.current) last.current.shown = shownRows(canvas.current);
  });
}

function shownRows(canvas: HTMLElement | null): Map<string, HTMLElement> {
  return new Map([...(canvas?.querySelectorAll<HTMLElement>(":scope > [data-motion-key]") ?? [])].map((el) => [el.dataset.motionKey!, el]));
}

const topOf = (el: HTMLElement) => Number(/translateY\(([-\d.]+)px\)/.exec(el.style.transform)?.[1] ?? 0);
const byTop = (a: HTMLElement, b: HTMLElement) => topOf(a) - topOf(b);

/** React has already removed `el`; a copy of it slides out of the list under the rows that take its place. */
function slideAway(canvas: HTMLElement, el: HTMLElement, top: number): void {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll("*")]) for (const name of ["id", "role", "data-row-key", "data-motion-key", "data-thread-id", "aria-label"]) node.removeAttribute(name);
  copy.dataset.ghost = "";
  copy.setAttribute("inert", "");
  copy.setAttribute("aria-hidden", "true");
  copy.style.transform = `translateY(${top}px)`;
  copy.style.pointerEvents = "none";
  canvas.append(copy);
  playOut(copy, [{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: "-40px 0" }], { duration: 130, easing: EASE_LEAVE });
}
