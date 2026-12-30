import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { SPRING, SPRING_MS, canAnimate, currentShift, settle } from "./core";

/**
 * One highlight that travels: when the element matching `selector` changes, its `::before` starts where the last one's
 * was. The highlight must be drawn by `::before`, behind the content (`z-index: -1` in an isolated container).
 */
export function useGlide(container: RefObject<HTMLElement | null>, selector: string): void {
  const last = useRef<HTMLElement | null>(null);
  // Every render: which element is current is only known from the DOM, and one query is cheap.
  useLayoutEffect(() => {
    const on = container.current?.querySelector<HTMLElement>(selector) ?? null;
    const from = last.current;
    last.current = on;
    if (!on || !from || on === from || !from.isConnected || !canAnimate()) return;
    const a = from.getBoundingClientRect();
    const b = on.getBoundingClientRect();
    if (a.width === 0 || b.width === 0) return;
    on.animate(
      [
        { translate: `${a.left - b.left}px ${a.top - b.top}px`, width: `${a.width}px`, height: `${a.height}px` },
        { translate: "0px 0px", width: `${b.width}px`, height: `${b.height}px` },
      ],
      { duration: SPRING_MS, easing: SPRING, pseudoElement: "::before" },
    );
  });
}

/** Slides a container's children to their new places when one is added or removed. */
export function useStackShift(container: RefObject<HTMLElement | null>, count: number): void {
  const tops = useRef(new Map<Element, number>());
  useLayoutEffect(() => {
    const children = [...(container.current?.children ?? [])] as HTMLElement[];
    const next = new Map<Element, number>(children.map((el) => [el, el.offsetTop - (container.current?.offsetHeight ?? 0)]));
    if (canAnimate()) {
      for (const [el, top] of next) {
        const was = tops.current.get(el);
        if (was !== undefined && was !== top) settle(el, { x: 0, y: was - top + currentShift(el).y });
      }
    }
    tops.current = next;
  }, [container, count]);
}

/** Rolls a number up or down when it changes, in the direction it changed. */
export function useTick(ref: RefObject<HTMLElement | null>, value: number): void {
  const last = useRef(value);
  useEffect(() => {
    const up = value > last.current;
    const changed = value !== last.current;
    last.current = value;
    if (changed && ref.current && canAnimate()) {
      ref.current.animate([{ opacity: 0, translate: `0 ${up ? 8 : -8}px` }, { opacity: 1, translate: "0 0" }], { duration: 320, easing: SPRING });
    }
  }, [ref, value]);
}
