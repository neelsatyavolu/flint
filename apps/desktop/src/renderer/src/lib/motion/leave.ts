import type { RefCallback } from "react";
import { EASE_LEAVE, EASE_OUT, SPRING, SPRING_MS, canAnimate } from "./core";

type Exit = { root: Keyframe; panel?: Keyframe; ms: number; easing?: string; z: string };

const EXITS = {
  /** Menus and popovers fall back towards what opened them. */
  panel: { root: { opacity: 0, scale: "0.95", filter: "blur(3px)" }, ms: 130, z: "var(--z-menu)" },
  /** Dialogs, pickers and the palette: the dimming fades while the panel inside ([data-panel]) sinks. */
  veil: { root: { opacity: 0 }, panel: { scale: "0.97", translate: "0 10px" }, ms: 160, z: "var(--z-dialog)" },
  sheet: { root: { opacity: 0 }, panel: { translate: "100% 0" }, ms: 220, z: "var(--z-dialog)" },
  toast: { root: { opacity: 0, translate: "32px 0", scale: "0.97" }, ms: 180, z: "var(--z-toast)" },
  ask: { root: { opacity: 0, scale: "0.92", translate: "0 12px" }, ms: 170, z: "60" },
  /** Drops out of the window like a sheet of paper, solid all the way, so the list never shows through it. */
  composer: { root: { translate: "0 100%", boxShadow: "var(--shadow)" }, ms: 260, easing: "cubic-bezier(0.5, 0, 0.8, 0.4)", z: "40" },
  sidebar: { root: { translate: "-100% 0" }, ms: SPRING_MS, easing: SPRING, z: "39" },
  drawer: { root: { translate: "-105% 0" }, ms: 220, easing: EASE_OUT, z: "41" },
  pane: { root: { opacity: 0, scale: "0.985" }, ms: 150, z: "39" },
  backdrop: { root: { opacity: 0 }, ms: 200, z: "40" },
} satisfies Record<string, Exit>;

export type ExitKind = keyof typeof EXITS;

/** A lifeless copy of `el`: no ids, roles or frames, so nothing can find it, focus it or load through it. */
function lifeless(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    node.removeAttribute("id");
    node.removeAttribute("role");
    node.removeAttribute("aria-label");
  }
  copy.querySelectorAll("iframe").forEach((frame) => frame.replaceWith(document.createElement("div")));
  copy.dataset.ghost = "";
  copy.setAttribute("inert", "");
  copy.setAttribute("aria-hidden", "true");
  return copy;
}

/** A copy pinned to the window exactly where `el` is, or null when `el` isn't showing. */
export function ghostOf(el: HTMLElement): HTMLElement | null {
  const box = el.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return null;
  const look = getComputedStyle(el);
  const copy = lifeless(el);
  Object.assign(copy.style, {
    position: "fixed", inset: "auto", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
    maxWidth: "none", maxHeight: "none", margin: "0", transform: "none", opacity: look.opacity, pointerEvents: "none",
  });
  return copy;
}

/** Plays `frames` on a copy and removes it. The timer covers a window that is hidden, where animations don't finish. */
export function playOut(copy: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions & { duration: number }): void {
  const remove = () => copy.remove();
  copy.animate(frames, { fill: "forwards", ...options }).finished.then(remove, remove);
  setTimeout(remove, options.duration + Number(options.delay ?? 0) + 200);
}

function leave(el: HTMLElement, kind: ExitKind): void {
  if (!canAnimate()) return;
  // A portal can take its content off the page before refs detach. That content places itself in the window, so a plain
  // copy lands in the same spot; anything else is pinned where it was.
  const copy = el.isConnected ? ghostOf(el) : lifeless(el);
  if (!copy) return;
  const scrolled = [el, ...el.querySelectorAll("*")].map((n) => n.scrollTop);
  // React detaches refs just before it removes the element, and also when it only re-runs them (StrictMode).
  queueMicrotask(() => {
    if (el.isConnected) return;
    const exit: Exit = EXITS[kind];
    copy.style.zIndex = exit.z;
    document.body.append(copy);
    [copy, ...copy.querySelectorAll("*")].forEach((n, i) => { if (scrolled[i]) n.scrollTop = scrolled[i]; });
    const timing = { duration: exit.ms, easing: exit.easing ?? EASE_LEAVE };
    if (exit.panel) copy.querySelector("[data-panel]")?.animate([{}, exit.panel], { ...timing, fill: "forwards" });
    playOut(copy, [{}, exit.root], timing);
  });
}

const refs = new Map<ExitKind, RefCallback<HTMLElement>>();

/**
 * A ref that animates its element out when React removes it. The element itself goes at once, so focus, keys and clicks
 * never wait for the animation; what moves is a copy.
 */
export function leaveRef(kind: ExitKind): RefCallback<HTMLElement> {
  const known = refs.get(kind);
  if (known) return known;
  const ref: RefCallback<HTMLElement> = (el) => (el ? () => leave(el, kind) : undefined);
  refs.set(kind, ref);
  return ref;
}
