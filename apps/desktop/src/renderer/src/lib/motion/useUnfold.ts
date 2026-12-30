import { useLayoutEffect, useRef, type RefObject } from "react";
import { SPRING, canAnimate } from "./core";

/** Something that arrives after its page was shown makes room for itself instead of pushing the rest down at once. */
export function useUnfold<T extends HTMLElement>(late = true): RefObject<T | null> {
  const ref = useRef<T>(null);
  const first = useRef(late);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !first.current || !canAnimate()) return;
    const full = el.offsetHeight;
    const run = el.animate(
      [{ height: "0px", opacity: 0, overflow: "clip", marginBlock: "0px", paddingBlock: "0px" }, { height: `${full}px`, opacity: 1, overflow: "clip" }],
      { duration: 360, easing: SPRING },
    );
    return () => run.cancel();
  }, []);
  return ref;
}
