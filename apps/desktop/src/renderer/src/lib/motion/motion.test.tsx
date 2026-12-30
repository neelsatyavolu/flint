import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListMotion } from "../../features/mail/useListMotion";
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

function List({ keys, list = "inbox", stale = false }: { keys: string[]; list?: string; stale?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const memo = useRef({ id: "", rows: [] as { key: string }[], offsets: [] as number[] });
  if (memo.current.id !== keys.join()) memo.current = { id: keys.join(), rows: keys.map((key) => ({ key })), offsets: keys.map((_, i) => i * 60) };
  const { rows, offsets } = memo.current;
  useListMotion(ref, rows, offsets, list, { stale, quiet: false });
  return <div ref={ref}>{rows.map((r, i) => <div key={r.key} data-motion-key={r.key} style={{ transform: `translateY(${i * 60}px)` }}>{r.key}</div>)}</div>;
}
const moved = () => calls.filter((c) => !c.el.hasAttribute("data-ghost")).map((c) => [c.el.textContent, c.frames[0]!.translate]);

describe("useListMotion", () => {
  it("slides the row that left away and closes the gap", () => {
    const { rerender } = render(<List keys={["a", "b", "c"]} />);
    calls = [];
    rerender(<List keys={["a", "c"]} />);
    expect(ghosts()).toHaveLength(1);
    expect(ghosts()[0]!.textContent).toBe("b");
    expect(moved()).toEqual([["c", "0px 60px"]]);
  });

  it("does nothing when a render leaves the rows as they are", () => {
    const { rerender } = render(<List keys={["a", "b"]} />);
    calls = [];
    rerender(<List keys={["a", "b"]} />);
    expect(calls).toHaveLength(0);
  });

  it("waits for a new mailbox's own rows, then brings them in without sending the old ones off", () => {
    const { rerender } = render(<List keys={["a", "b"]} />);
    calls = [];
    rerender(<List keys={["b", "a"]} list="sent" stale />);
    expect(calls).toHaveLength(0);
    rerender(<List keys={["x", "y"]} list="sent" />);
    expect(ghosts()).toHaveLength(0);
    expect(moved()).toEqual([["x", "0px 10px"], ["y", "0px 10px"]]);
  });

  it("does not move anything when a big batch leaves at once", () => {
    const keys = Array.from({ length: 30 }, (_, i) => `r${i}`);
    const { rerender } = render(<List keys={keys} />);
    calls = [];
    rerender(<List keys={keys.slice(20)} />);
    expect(calls).toHaveLength(0);
  });
});
