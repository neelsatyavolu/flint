import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_OUT, SPRING, canAnimate } from "../../lib/motion";
import { listStore } from "../../state/listStore";

/** Holding j or k swaps conversations faster than this; they then change with no motion. */
const RAPID_MS = 260;
const TRAVEL = 22;

const placeOf = (id: number) => listStore.getState().items.findIndex((i) => i.id === id);

/**
 * A newly opened conversation arrives from the side of the list it sits on: from below for the next one, from above for
 * the one before. The whole scroller moves, so positions measured inside it (opening on the newest message) stay true.
 */
export function useReaderMotion(scroller: RefObject<HTMLElement | null>, id: number | undefined): void {
  const last = useRef<{ id: number | undefined; place: number; at: number }>({ id: undefined, place: -1, at: 0 });
  const running = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    const before = last.current;
    if (before.id === id) return;
    // The scroller is shared: a conversation must not inherit the unfinished arrival of the one before it.
    running.current.forEach((a) => a.cancel());
    running.current = [];
    const now = performance.now();
    const place = id === undefined ? -1 : placeOf(id);
    last.current = { id, place, at: now };
    const el = scroller.current;
    if (!el || id === undefined || now - before.at < RAPID_MS || !canAnimate()) return;
    const from = before.id !== undefined && place !== -1 && before.place > place ? -TRAVEL : TRAVEL;
    running.current = [
      el.animate([{ translate: `0 ${from}px` }, { translate: "0 0" }], { duration: 400, easing: SPRING }),
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: EASE_OUT }),
    ];
  }, [scroller, id]);
}
