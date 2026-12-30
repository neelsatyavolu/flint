import { describe, expect, it, vi } from "vitest";
import { onUserScroll, scrollTargetTop } from "./scrollTarget";

/** jsdom has no layout, so scrollTop is a plain value here. */
function scroller(top: number) {
  const el = document.createElement("div");
  let value = top;
  Object.defineProperty(el, "scrollTop", { get: () => value, set: (v: number) => { value = v; } });
  return el;
}

describe("scrollTargetTop", () => {
  it("opens at the top when the newest card starts in the upper half, however tall it is", () => {
    expect(scrollTargetTop({ cardTop: 180, cardHeight: 2000, viewport: 800, clearance: 16 })).toBe(0);
  });
  it("shows a short newest card in full at the end of a long thread, and a tall one from its top", () => {
    expect(scrollTargetTop({ cardTop: 1200, cardHeight: 200, viewport: 800, clearance: 16 })).toBe(616);
    expect(scrollTargetTop({ cardTop: 1200, cardHeight: 900, viewport: 800, clearance: 16 })).toBe(1184);
  });
});

describe("onUserScroll", () => {
  it("ignores the scroll event from the position the reader set itself", () => {
    const el = scroller(400);
    const onUser = vi.fn();
    onUserScroll(el, () => 400, onUser);
    el.dispatchEvent(new Event("scroll"));
    expect(onUser).not.toHaveBeenCalled();
  });

  it("hands the view to the user when it moves without a wheel event reaching the reader (scrolling over a mail frame)", () => {
    const el = scroller(400);
    const onUser = vi.fn();
    onUserScroll(el, () => 400, onUser);
    el.scrollTop = 520;
    el.dispatchEvent(new Event("scroll"));
    expect(onUser).toHaveBeenCalledTimes(1);
  });

  it("stops listening once cleaned up", () => {
    const el = scroller(400);
    const onUser = vi.fn();
    onUserScroll(el, () => 400, onUser)();
    el.scrollTop = 0;
    el.dispatchEvent(new Event("scroll"));
    expect(onUser).not.toHaveBeenCalled();
  });
});
