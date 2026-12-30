import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, CalendarInfo } from "@flint/core";
import { AskDialog } from "./AskDialog";
import { askChange, calendarStore } from "./calendarStore";
import type { CalendarActions } from "./useCalendarActions";

const event = { id: "e", calendarId: "c", title: "Lunch", start: 0, end: 1, allDay: false, repeats: false, editable: true, guests: [{ name: "Ana", address: "ana@x.example", response: "accepted", optional: false, isYou: false, isOrganizer: false }] } as unknown as CalendarEvent;
const open = (provider: CalendarInfo["provider"]) => {
  calendarStore.setState({ calendars: [{ id: "c", provider } as CalendarInfo] });
  askChange({ event, patch: { title: "Late lunch" } });
  render(<AskDialog actions={{ change: vi.fn(), remove: vi.fn() } as unknown as CalendarActions} />);
};
afterEach(() => { cleanup(); askChange(null); });

describe("asking before guests hear about a change", () => {
  it("offers to stay quiet where the calendar can", () => {
    open("google");
    expect(screen.getByRole("button", { name: "Save without telling" })).toBeTruthy();
  });
  it("doesn't promise that on a server that emails guests itself", () => {
    open("caldav");
    expect(screen.queryByRole("button", { name: "Save without telling" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save and tell guests" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });
});
