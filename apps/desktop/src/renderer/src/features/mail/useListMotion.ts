import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_LEAVE, EASE_OUT, canAnimate, cascade, currentShift, playOut, settle } from "../../lib/motion";
import { listStore } from "../../state/listStore";

type Layout = { /** The list these rows belong to. */ list: string | null; tops: Map<string, number>; shown: Map<string, HTMLElement>; height: number; /** Where it was scrolled to. */ scrolled: number };

/** Rows below a gap follow each other up by this much, up to the cap. */
const FOLLOW_MS = 12;
const FOLLOW_MAX_MS = 150;
const CLEAR_MS = 60;
const MAX_TRAVEL = 320;
/** For a row that is given a new place while it moves: it sets off at about the speed it had. */
const CARRY_ON = "cubic-bezier(0.25, 0.6, 0.3, 1)";
export const LEAVE_MS = 130;
const DISSOLVE_OUT_MS = 160;
const DISSOLVE_WAIT_MS = 90;
const DISSOLVE_IN_MS = 340;
/** Starts and ends gently: a quick start would read as a cut. */
const DISSOLVE = "cubic-bezier(0.4, 0, 0.4, 1)";

const travel = (px: number) => Math.max(-MAX_TRAVEL, Math.min(px, MAX_TRAVEL));

/**
 * Motion for the virtualized list: the first list comes in row by row; another one dissolves in where it was; a row that leaves slides away and the rows below
 * close the gap; new mail opens one. Runs only when the rows themselves change, never while scrolling, and moves rows
 * with `translate` so the virtualizer's own `transform` is left alone. `pane` holds the list and outlives it, so the
 * last row can leave too.
 */
export function useListMotion(
  pane: RefObject<HTMLElement | null>, canvas: RefObject<HTMLElement | null>, rows: readonly { key: string }[], offsets: readonly number[], list: string | null,
  { stale, pending, quiet }: { stale: boolean; /** Loading with nothing to show yet. */ pending: boolean; quiet: boolean },
): void {
  const last = useRef<Layout | null>(null);

  const rowsRef = useRef(rows);
  useLayoutEffect(() => {
    const before = last.current;
    // A new list is named, and may regroup the old rows, before its own rows load. Until then nothing has arrived.
    if (pending || (before && (stale || rowsRef.current === rows))) return;
    rowsRef.current = rows;
    const tops = new Map(rows.map((r, i) => [r.key, offsets[i] ?? 0]));
    const shown = shownRows(canvas.current);
    const height = canvas.current?.offsetHeight ?? 0;
    last.current = { list, tops, shown, height, scrolled: 0 };
    if (!pane.current || quiet || !canAnimate()) return;
    const same = before?.list === list;
    const leaving = same ? [...before.shown].filter(([key]) => !tops.has(key)) : [];
    // The rows are also worked out again every minute; an empty list that stays empty has nothing to show for it.
    if (rows.length === 0 && (!same || before.tops.size > 0)) {
      pane.current.firstElementChild?.animate([{ opacity: 0, translate: "0 8px" }, { opacity: 1, translate: "0 0" }], { duration: 320, delay: leaving.length > 0 ? LEAVE_MS : 0, easing: EASE_OUT, fill: "backwards" });
    }
    if (!same) {
      if (before) dissolve(pane.current, before, tops, shown, listStore.getState().place().scrollTop);
      else cascade([...shown.values()].sort(byTop));
      return;
    }
    // Where the list was scrolled to. A shorter list can end above that, and the browser then scrolls it back at once.
    const scrolled = listStore.getState().place().scrollTop;
    const pulled = canvas.current && height < before.height ? Math.max(0, scrolled - (canvas.current.parentElement?.scrollTop ?? 0)) : 0;
    const home = canvas.current ?? pane.current;
    for (const [key, el] of leaving) {
      const top = before.tops.get(key) ?? 0;
      if (top < scrolled - el.clientHeight - 100 || top > scrolled + pane.current.clientHeight) continue;
      slideAway(home, el, top - (canvas.current ? pulled : scrolled));
    }
    // The row that left clears out before the others reach its place.
    let delay = leaving.length > 0 ? CLEAR_MS : 0;
    const move = (el: HTMLElement, gap: number) => {
      // Already on its way there: a refresh in the middle of the move must not stop it and start it again.
      if (Math.abs(gap) < 1) return;
      const moving = currentShift(el).y;
      // One on its way elsewhere goes on from where it is, without waiting or slowing down first.
      if (Math.abs(moving) >= 1) settle(el, { x: 0, y: travel(gap) + moving }, { easing: CARRY_ON });
      else settle(el, { x: 0, y: travel(gap) }, { delay });
      delay = Math.min(delay + FOLLOW_MS, FOLLOW_MAX_MS);
    };
    for (const [key, el] of [...shown].sort(([, a], [, b]) => byTop(a, b))) {
      const was = before.tops.get(key);
      if (was === undefined) {
        el.animate([{ opacity: 0, translate: "0 -14px" }, { opacity: 1, translate: "0 0" }], { duration: 300, easing: EASE_OUT });
        continue;
      }
      // A row lifted from far down the list comes in from just outside its place, not from thousands of pixels away.
      move(el, was - tops.get(key)! - pulled);
    }
    // What stands after the rows (older mail, search hints) follows them up.
    if (canvas.current && height < before.height) {
      for (let el = canvas.current.nextElementSibling; el instanceof HTMLElement; el = el.nextElementSibling) move(el, before.height - height - pulled);
    }
  }, [pane, canvas, rows, offsets, list, stale, pending, quiet]);

  // The rows on screen can change by scrolling alone, so keep the elements fresh for whichever change comes next.
  useLayoutEffect(() => {
    if (!last.current) return;
    last.current.shown = shownRows(canvas.current);
    last.current.scrolled = canvas.current?.parentElement?.scrollTop ?? 0;
  });
}

function shownRows(canvas: HTMLElement | null): Map<string, HTMLElement> {
  return new Map([...(canvas?.querySelectorAll<HTMLElement>(":scope > [data-motion-key]") ?? [])].map((el) => [el.dataset.motionKey!, el]));
}

const topOf = (el: HTMLElement) => Number(/translateY\(([-\d.]+)px\)/.exec(el.style.transform)?.[1] ?? 0);
const byTop = (a: HTMLElement, b: HTMLElement) => topOf(a) - topOf(b);

/** Rows still fading in. Its progress is a row's opacity, also after React has taken the row off the page. */
const arriving = new WeakMap<Element, Animation>();
const opacityOf = (el: Element) => arriving.get(el)?.effect?.getComputedTiming().progress ?? 1;

/**
 * One list dissolves into another. Nothing moves, and a row both have in the same spot just stays. The old rows are
 * mostly gone before the new ones are readable, so the pane is never cut to empty and text never piles up on text.
 */
function dissolve(pane: HTMLElement, before: Layout, tops: Map<string, number>, shown: Map<string, HTMLElement>, scrolled: number): void {
  const wasAt = (key: string) => (before.tops.get(key) ?? 0) - before.scrolled;
  const stays = (key: string) => before.shown.has(key) && Math.abs(wasAt(key) - (tops.get(key) ?? Infinity) + scrolled) < 1;
  const scroller = pane.querySelector<HTMLElement>("[data-scroller]");
  // A list that waited for the next one is dimmed, and its rows leave from there.
  const dim = scroller ? Number(getComputedStyle(scroller).opacity || 1) : 1;
  for (const [key, el] of before.shown) {
    const top = wasAt(key);
    if (stays(key) || top < -el.clientHeight - 100 || top > pane.clientHeight) continue;
    playOut(leaveCopy(pane, el, top), [{ opacity: dim * opacityOf(el) }, { opacity: 0 }], { duration: DISSOLVE_OUT_MS, easing: DISSOLVE });
  }
  const arrive = (el: Element) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DISSOLVE_IN_MS, delay: DISSOLVE_WAIT_MS, easing: DISSOLVE, fill: "backwards" });
  for (const [key, el] of shown) if (!stays(key)) arriving.set(el, arrive(el));
  const label = scroller?.querySelector("[data-pinned-label]");
  if (label) arrive(label);
}

/** React has already removed `el`; a copy of it slides out of the list under the rows that take its place. */
function slideAway(home: HTMLElement, el: HTMLElement, top: number): void {
  playOut(leaveCopy(home, el, top), [{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: "-40px 0" }], { duration: LEAVE_MS, easing: EASE_LEAVE });
}

/** A lifeless copy of a row, `top` pixels down `home`. */
function leaveCopy(home: HTMLElement, el: HTMLElement, top: number): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll("*")]) for (const name of ["id", "role", "data-row-key", "data-motion-key", "data-thread-id", "aria-label"]) node.removeAttribute(name);
  copy.dataset.ghost = "";
  copy.setAttribute("inert", "");
  copy.setAttribute("aria-hidden", "true");
  copy.style.transform = `translateY(${top}px)`;
  copy.style.pointerEvents = "none";
  home.append(copy);
  return copy;
}
