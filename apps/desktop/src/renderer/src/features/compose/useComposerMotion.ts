import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_LEAVE, EASE_OUT, SPRING, canAnimate, ghostOf, playOut } from "../../lib/motion";

/** What was pressed last, so a composer can open out of the button, draft row or chip that opened it. */
let pressed: { box: DOMRect; at: number } | null = null;
const PRESS_COUNTS_MS = 800;

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", (e) => {
    const el = e.target instanceof Element ? e.target.closest("button, [data-row-key]") : null;
    pressed = el ? { box: el.getBoundingClientRect(), at: performance.now() } : null;
  }, true);
}

/** The pressed control, or the Compose button when a shortcut opened it. */
function origin(): DOMRect | undefined {
  if (pressed && performance.now() - pressed.at < PRESS_COUNTS_MS) return pressed.box;
  return document.querySelector("[data-compose-origin]")?.getBoundingClientRect();
}

/** The composer unfolds from what opened it, and shrinks into its chip in the corner when minimized. */
export function useComposerMotion(slot: RefObject<HTMLElement | null>, minimized: boolean): void {
  const was = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = minimized;
    const el = slot.current;
    if (!el || before === minimized || !canAnimate()) return;
    if (minimized) {
      if (before !== null) shrink(el);
      return;
    }
    const box = el.getBoundingClientRect();
    const from = origin();
    const clamp = (n: number, max: number) => Math.max(0, Math.min(n, max));
    const inset = from
      ? [clamp(from.top - box.top, box.height - 40), clamp(box.right - from.right, box.width - 40), clamp(box.bottom - from.bottom, box.height - 40), clamp(from.left - box.left, box.width - 40)]
      : [box.height * 0.3, box.width * 0.3, box.height * 0.3, box.width * 0.3];
    el.animate(
      [{ clipPath: `inset(${inset.map((n) => `${Math.round(n)}px`).join(" ")} round 12px)` }, { clipPath: "inset(0px 0px 0px 0px round 0px)" }],
      { duration: 460, easing: EASE_OUT },
    );
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 40 });
    const parts = el.firstElementChild?.children ?? [];
    [...parts].forEach((part, i) => {
      part.animate([{ opacity: 0, translate: "0 18px" }, { opacity: 1, translate: "0 0" }], { duration: 440, delay: 70 + i * 45, easing: SPRING, fill: "backwards" });
    });
  }, [slot, minimized]);
}

function shrink(el: HTMLElement): void {
  // Already hidden by the time this runs: show it for the length of one measurement.
  el.hidden = false;
  const copy = ghostOf(el);
  el.hidden = true;
  if (!copy) return;
  copy.hidden = false;
  copy.style.zIndex = "44";
  copy.style.boxShadow = "var(--shadow)";
  copy.style.transformOrigin = "calc(100% - 90px) calc(100% - 32px)";
  document.body.append(copy);
  playOut(copy, [{ opacity: 1, scale: "1", borderRadius: "0px" }, { opacity: 0.9, offset: 0.6 }, { opacity: 0, scale: "0.16 0.05", borderRadius: "40px" }], { duration: 280, easing: EASE_LEAVE });
}
