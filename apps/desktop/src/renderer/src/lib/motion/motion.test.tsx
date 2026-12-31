import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListMotion } from "../../features/mail/useListMotion";
import { listStore } from "../../state/listStore";
import { Reveal, leaveRef } from ".";

type Call = { el: Element; frames: Keyframe[] };
let calls: Call[] = [];
let finishers: (() => void)[] = [];
let reduced = false;

beforeEach(() => {
  calls = [];
  finishers = [];
  reduced = false;
  vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener: () => {}, removeEventListener: () => {} }));
  Element.prototype.animate = function (frames) {
    calls.push({ el: this, frames: frames as Keyframe[] });
    const anim = { cancel: () => {}, playState: "running", onfinish: null as null | (() => void), finished: new Promise<void>((done) => finishers.push(done)) };
    finishers.push(() => anim.onfinish?.());
    return anim as unknown as Animation;
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40, x: 0, y: 0, toJSON: () => ({}) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).animate;
  document.querySelectorAll("[data-ghost]").forEach((n) => n.remove());
});
const ghosts = () => document.querySelectorAll("[data-ghost]");
const settleAll = () => act(async () => { finishers.forEach((f) => f()); });

function Closable() {
  const [open, setOpen] = useState(true);
  return open ? <div ref={leaveRef("panel")} role="dialog" id="d"><button onClick={() => setOpen(false)}>Close</button></div> : null;
}

describe("leaveRef", () => {
  it("removes the element at once and animates a copy nothing can find or focus", async () => {
    render(<Closable />);
    await act(async () => { fireEvent.click(screen.getByText("Close")); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ghosts()).toHaveLength(1);
    expect(ghosts()[0]!.hasAttribute("inert")).toBe(true);
    expect(document.getElementById("d")).toBeNull();
    await settleAll();
    expect(ghosts()).toHaveLength(0);
  });

  it("just closes under Reduce Motion", async () => {
    reduced = true;
    render(<Closable />);
    await act(async () => { fireEvent.click(screen.getByText("Close")); });
    expect(ghosts()).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

describe("Reveal", () => {
  it("keeps its children, inert, until they have folded away", async () => {
    const { rerender } = render(<Reveal open><p>Row</p></Reveal>);
    rerender(<Reveal open={false}><p>Row</p></Reveal>);
    expect(screen.getByText("Row").parentElement!.hasAttribute("inert")).toBe(true);
    await settleAll();
    expect(screen.queryByText("Row")).toBeNull();
  });
});

function List({ keys, list = "inbox", stale = false, fresh = false }: { keys: string[]; list?: string; stale?: boolean; /** The same rows, worked out again. */ fresh?: boolean }) {
  const pane = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const memo = useRef({ id: "", rows: [] as { key: string }[], offsets: [] as number[] });
  if (fresh || memo.current.id !== keys.join()) memo.current = { id: keys.join(), rows: keys.map((key) => ({ key })), offsets: keys.map((_, i) => i * 60) };
  const { rows, offsets } = memo.current;
  useListMotion(pane, ref, rows, offsets, list, { stale, pending: false, quiet: false });
  return (
    <div ref={pane}>
      {rows.length === 0 ? <p>Nothing here</p> : (
        <div data-scroller>
          <div ref={ref} style={{ height: rows.length * 60 }}>{rows.map((r, i) => <div key={r.key} data-motion-key={r.key} style={{ transform: `translateY(${i * 60}px)` }}>{r.key}</div>)}</div>
          <p>Footer</p>
        </div>
      )}
    </div>
  );
}
const moved = () => calls.filter((c) => !c.el.hasAttribute("data-ghost")).map((c) => [c.el.textContent, c.frames[0]!.translate]);

describe("useListMotion", () => {
  let scrollTop = 0;
  beforeEach(() => {
    scrollTop = 0;
    listStore.getState().savePlace({ scrollTop: 0 });
    // jsdom has no layout: the pane is 600px tall and a canvas is as tall as its style says.
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return Number.parseFloat(this.style.height) || 0; });
    vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => scrollTop);
  });

  it("slides the row that left away and closes the gap", () => {
    const { rerender } = render(<List keys={["a", "b", "c"]} />);
    calls = [];
    rerender(<List keys={["a", "c"]} />);
    expect(ghosts()).toHaveLength(1);
    expect(ghosts()[0]!.textContent).toBe("b");
    expect(moved()).toEqual([["c", "0px 60px"], ["Footer", "0px 60px"]]);
  });

  it("sends the last row off too, then brings in what stands in for the list", () => {
    const { rerender } = render(<List keys={["a"]} />);
    calls = [];
    rerender(<List keys={[]} />);
    expect(ghosts()).toHaveLength(1);
    expect(ghosts()[0]!.textContent).toBe("a");
    expect(moved()).toEqual([["Nothing here", "0 8px"]]);
    // The rows are worked out again every minute; an empty list doesn't come in again for that.
    calls = [];
    rerender(<List keys={[]} fresh />);
    expect(calls).toHaveLength(0);
  });

  it("brings the rows above down when a shorter list is scrolled back at its end", () => {
    const { rerender } = render(<List keys={["a", "b", "c"]} />);
    listStore.getState().savePlace({ scrollTop: 60 });
    calls = [];
    rerender(<List keys={["a", "c"]} />);
    // The end stays at the bottom of the window, so the row below is already in place and the one above comes down.
    expect((ghosts()[0] as HTMLElement).style.transform).toBe("translateY(0px)");
    expect(moved()).toEqual([["a", "0px -60px"]]);
  });

  it("leaves rows that are on their way alone when a refresh changes nothing about where they go", () => {
    const { rerender } = render(<List keys={["a", "b", "c"]} />);
    rerender(<List keys={["b", "c"]} />);
    calls = [];
    rerender(<List keys={["b", "c", "d"]} />);
    expect(moved()).toEqual([["d", "0 -14px"]]);
  });

  it("does nothing when a render leaves the rows as they are", () => {
    const { rerender } = render(<List keys={["a", "b"]} />);
    calls = [];
    rerender(<List keys={["a", "b"]} />);
    expect(calls).toHaveLength(0);
  });

  it("waits for a new mailbox's own rows, then dissolves into it without moving a row", () => {
    const { rerender } = render(<List keys={["a", "b"]} />);
    calls = [];
    rerender(<List keys={["b", "a"]} list="sent" stale />);
    expect(calls).toHaveLength(0);
    rerender(<List keys={["x", "y"]} list="sent" />);
    const out = [{ opacity: 1 }, { opacity: 0 }];
    const arrive = [{ opacity: 0 }, { opacity: 1 }];
    expect(calls.map((c) => [c.el.textContent, c.el.hasAttribute("data-ghost"), c.frames])).toEqual([["b", true, out], ["a", true, out], ["x", false, arrive], ["y", false, arrive]]);
  });

  it("leaves a row alone when both lists have it in the same spot on screen", () => {
    const { rerender } = render(<List keys={["a", "b"]} />);
    calls = [];
    rerender(<List keys={["a", "c"]} list="account" />);
    expect(moved()).toEqual([["c", undefined]]);
    // Scrolled down, the same place in the list is another place on screen.
    scrollTop = 60;
    rerender(<List keys={["a", "c"]} list="account" />);
    calls = [];
    rerender(<List keys={["a", "d"]} list="inbox" />);
    expect(moved()).toEqual([["a", undefined], ["d", undefined]]);
    // The old rows fade where they were on screen.
    expect([...ghosts()].slice(-2).map((g) => (g as HTMLElement).style.transform)).toEqual(["translateY(-60px)", "translateY(0px)"]);
  });

  it("copies only the rows in sight when a big batch leaves at once", () => {
    const keys = Array.from({ length: 30 }, (_, i) => `r${i}`);
    const { rerender } = render(<List keys={keys} />);
    calls = [];
    rerender(<List keys={keys.slice(20)} />);
    expect(ghosts()).toHaveLength(11);
  });
});
