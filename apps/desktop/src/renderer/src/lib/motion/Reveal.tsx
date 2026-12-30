import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { EASE_OUT, SPRING, canAnimate } from "./core";

/** Unfolds its children when `open` turns true and folds them away before removing them. */
export function Reveal({ open, className, children }: { open: boolean; className?: string; children: ReactNode }) {
  const [shown, setShown] = useState(open);
  const ref = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  /** Height when the last fold was interrupted, so turning back starts from there. */
  const height = useRef(0);
  if (open && !shown) setShown(true);

  useLayoutEffect(() => {
    if (was.current === open) return;
    was.current = open;
    const el = ref.current;
    if (!el) return;
    if (!canAnimate()) {
      if (!open) setShown(false);
      return;
    }
    const full = el.scrollHeight;
    const from = height.current || (open ? 0 : full);
    const to = open ? full : 0;
    const run = el.animate(
      [{ height: `${from}px`, opacity: full ? Math.min(1, from / full) : 0, overflow: "clip" }, { height: `${to}px`, opacity: open ? 1 : 0, overflow: "clip" }],
      open ? { duration: 360, easing: SPRING } : { duration: 200, easing: EASE_OUT, fill: "forwards" },
    );
    run.onfinish = () => {
      height.current = 0;
      if (!open) setShown(false);
    };
    return () => {
      if (run.playState === "running") height.current = el.getBoundingClientRect().height;
      run.cancel();
    };
  }, [open]);

  if (!shown && !open) return null;
  return <div ref={ref} className={className} inert={!open || undefined}>{children}</div>;
}
