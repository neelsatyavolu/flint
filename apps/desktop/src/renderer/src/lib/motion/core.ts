/** The spring from tokens.css (--spring), for the Web Animations API, which can't read custom properties. */
export const SPRING = "linear(0, 0.0503, 0.1665, 0.3098, 0.4554, 0.5889, 0.7032, 0.796, 0.868, 0.9213, 0.9591, 0.9846, 1.0005, 1.0096, 1.014, 1.0152, 1.0145, 1.0127, 1.0105, 1.0083, 1.0063, 1.0046, 1.0031, 1.002, 1.0012, 1.0006, 1.0002, 1, 1)";
export const SPRING_MS = 420;
export const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
/** Leaving is quicker than arriving, and speeds up on its way out. */
export const EASE_LEAVE = "cubic-bezier(0.4, 0, 1, 1)";

/** False under Reduce Motion, and where the Web Animations API is missing (tests). Callers then show the end state at once. */
export function canAnimate(): boolean {
  return typeof Element !== "undefined" && typeof Element.prototype.animate === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** How far an element is from its place right now, so a new move starts where an unfinished one was. */
export function currentShift(el: Element, pseudo?: string): { x: number; y: number } {
  const [x = "0", y = "0"] = getComputedStyle(el, pseudo).translate.split(" ");
  return { x: Number.parseFloat(x) || 0, y: Number.parseFloat(y) || 0 };
}

/** Moves an element from `x`,`y` away to its place. Uses `translate`, so it never fights a `transform` that positions it. */
export function settle(el: Element, from: { x: number; y: number }, options: KeyframeAnimationOptions = {}): Animation {
  return el.animate([{ translate: `${from.x}px ${from.y}px` }, { translate: "0px 0px" }], { duration: SPRING_MS, easing: SPRING, fill: "backwards", ...options });
}

/** Brings elements in one after another. The whole cascade is capped, so a long list never keeps anyone waiting. */
export function cascade(els: readonly Element[], { y = 10, step = 10, max = 12 }: { y?: number; step?: number; max?: number } = {}): void {
  if (!canAnimate()) return;
  els.forEach((el, i) => {
    el.animate(
      [{ opacity: 0, translate: `0px ${y}px` }, { opacity: 1, offset: 0.5 }, { opacity: 1, translate: "0px 0px" }],
      { duration: SPRING_MS, delay: Math.min(i, max) * step, easing: SPRING, fill: "backwards" },
    );
  });
}

/** The corner a floating panel grows from: the one nearest its anchor or the pointer. */
export function originFor(placement: string): string {
  const [side, align] = placement.split("-") as [string, string | undefined];
  const vertical = side === "top" ? "bottom" : side === "bottom" ? "top" : "center";
  const horizontal = side === "left" ? "right" : side === "right" ? "left" : align === "end" ? "right" : align === "start" ? "left" : "center";
  return `${vertical} ${horizontal}`;
}

/** Puts everything that is on its way in its place at once, for a window that is about to be seen. Endless motion is left alone. */
export function finishMotion(): void {
  if (typeof document.getAnimations !== "function") return;
  for (const run of document.getAnimations()) if (Number.isFinite(run.effect?.getComputedTiming().endTime ?? Infinity)) run.finish();
}
