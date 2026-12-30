import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {}, nativeTheme: {}, screen: {} }));
const { placeCard, placeCompose } = await import("./windows");
const area = { x: 0, y: 30, width: 1440, height: 870 };

describe("the event card beside the panel", () => {
  it("stands on the left with its arrow at the row", () => {
    const c = placeCard({ x: 900, y: 36, width: 344, height: 760 }, 400, 500, area);
    expect([c.side, c.bounds.x + c.bounds.width, c.bounds.y + c.arrow]).toEqual(["right", 900, 436]);
  });
  it("goes to the right without room on the left, and never past the screen", () => {
    expect(placeCard({ x: 100, y: 36, width: 344, height: 760 }, 400, 500, area)).toMatchObject({ side: "left", bounds: { x: 444 } });
    const low = placeCard({ x: 900, y: 36, width: 344, height: 860 }, 850, 500, area);
    expect(low.bounds.y + 8 + 500).toBeLessThanOrEqual(area.y + area.height);
    const tall = placeCard({ x: 900, y: 36, width: 344, height: 760 }, 20, 3000, area);
    expect(tall.bounds.y).toBeGreaterThanOrEqual(area.y);
  });
  it("puts a new event over the panel's middle, inside the screen", () => {
    expect(placeCompose({ x: 700, y: 36, width: 344, height: 760 }, area)).toEqual({ x: 602, y: 36, width: 540, height: 760 });
    expect(placeCompose({ x: 1090, y: 36, width: 344, height: 760 }, area).x).toBe(900);
  });
});
