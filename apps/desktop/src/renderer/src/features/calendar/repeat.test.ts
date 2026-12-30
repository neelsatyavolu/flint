import { describe, expect, it } from "vitest";
import { choiceOf, endingOn, lastDayOf, repeatChoices } from "./repeat";

describe("repeats", () => {
  it("words the choices for the day", () => {
    const labels = repeatChoices("2026-12-30").map((c) => c.label);
    expect(labels).toContain("Every Wednesday");
    expect(labels).toContain("Every month on the last Wednesday");
  });
  it("finds a rule among the choices in any order, and keeps one it doesn't know", () => {
    expect(choiceOf("BYDAY=WE;FREQ=WEEKLY;UNTIL=20270201T000000Z;WKST=SU", "2026-12-30")).toBe("FREQ=WEEKLY;BYDAY=WE");
    expect(choiceOf("FREQ=WEEKLY;INTERVAL=3", "2026-12-30")).toBe("FREQ=WEEKLY;INTERVAL=3");
  });
  it("sets and reads the last day", () => {
    for (const allDay of [true, false]) expect(lastDayOf(endingOn("FREQ=DAILY;COUNT=3", "2027-01-05", allDay))).toBe("2027-01-05");
    expect(endingOn("FREQ=DAILY;UNTIL=20270105", null, false)).toBe("FREQ=DAILY");
  });
});
