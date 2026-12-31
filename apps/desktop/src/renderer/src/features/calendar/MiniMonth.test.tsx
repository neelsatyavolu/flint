import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MiniMonth } from "./MiniMonth";
import styles from "./MiniMonth.module.css";

function Month({ start, folded = false }: { start: string; folded?: boolean }) {
  const [day, setDay] = useState(start);
  const [fold, setFold] = useState(folded);
  return <MiniMonth day={day} today={start} first={0} events={[]} colors={new Map()} folded={fold} onFold={() => setFold(!fold)} onPick={setDay} lead={day !== start ? <button type="button">Go to today</button> : null} />;
}
const leaving = (box: HTMLElement) => box.querySelector(`.${styles.leave}`);
const entering = (box: HTMLElement) => box.querySelector(`.${styles.enter}`);
const chosen = (box: HTMLElement) => box.querySelector('button[aria-pressed="true"]')?.getAttribute("data-day");

describe("MiniMonth", () => {
  it("shows the way back to today before the arrows, so they stay under the pointer", () => {
    render(<Month start="2026-12-30" />);
    fireEvent.click(screen.getByLabelText(/Dec.* 31/));
    expect(screen.getByText("Go to today").compareDocumentPosition(screen.getByLabelText("Previous month"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
  it("stays put for another day of the same month", () => {
    const { container } = render(<Month start="2026-12-16" />);
    fireEvent.click(screen.getByLabelText(/Dec.* 23/));
    expect(leaving(container)).toBeNull();
    expect(entering(container)).toBeNull();
  });
  it("folded, slides sideways to the next week inside a month", () => {
    const { container } = render(<Month start="2026-12-09" folded />);
    fireEvent.click(screen.getByLabelText("Next week"));
    expect(chosen(container)).toBe("2026-12-16");
    expect(entering(container)).not.toBeNull();
    // The day it left keeps its square on the way out.
    expect(leaving(container)?.querySelector("[data-on]")?.textContent).toBe("9");
  });
  it("folded, keeps the week still when the next day is in another month", () => {
    const { container } = render(<Month start="2026-12-31" folded />);
    fireEvent.keyDown(screen.getByRole("group", { name: "Pick a day" }), { key: "ArrowRight" });
    expect(chosen(container)).toBe("2027-01-01");
    expect(leaving(container)).toBeNull();
    expect(entering(container)).toBeNull();
    expect(screen.getByLabelText(/January 2027/)).toBeTruthy();
  });
  it("opens the right month after that", () => {
    const { container } = render(<Month start="2026-12-31" folded />);
    fireEvent.keyDown(screen.getByRole("group", { name: "Pick a day" }), { key: "ArrowRight" });
    fireEvent.click(screen.getByLabelText(/January 2027/));
    expect(container.querySelector('button[data-day="2027-01-31"]')).not.toBeNull();
    expect(chosen(container)).toBe("2027-01-01");
  });
});
