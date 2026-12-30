// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "@flint/core";
import { DEFAULT_CALENDAR_SETTINGS } from "@flint/core/calendar/types";
import { flint } from "../../../lib/api";
import * as host from "../../../lib/host";
import { AlertWindow } from "./AlertWindow";

const NOW = Date.parse("2026-12-30T17:00:00Z");
const MIN = 60_000;
const panel = { hide: vi.fn(async () => undefined), open: vi.fn(async () => undefined), later: vi.fn(async () => undefined), small: vi.fn(async () => undefined), onShown: () => () => undefined };
const event = (p: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e1", uid: "u1", calendarId: "work", title: "Design review", start: NOW + 5 * MIN, end: NOW + 35 * MIN, allDay: false, startDate: null, endDate: null, location: null, guests: [], status: "confirmed", alerts: null, conference: { kind: "meet", url: "https://meet.example/abc", label: "Google Meet", code: null, phone: null }, ...p,
}) as CalendarEvent;
const open = async (e: CalendarEvent | null) => {
  vi.spyOn(flint, "listEvents").mockResolvedValue({ events: e ? [e] : [], reminders: [], problems: [], syncedAt: NOW });
  vi.spyOn(flint, "listCalendars").mockResolvedValue([]);
  vi.spyOn(flint, "getSettings").mockResolvedValue({ calendar: { ...DEFAULT_CALENDAR_SETTINGS, menuBar: true } } as never);
  render(<AlertWindow eventId="e1" />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = async (name: RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await pass(250); };

beforeEach(() => { vi.useFakeTimers({ now: NOW }); vi.spyOn(host, "getHost").mockReturnValue({ panel } as never); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); Object.values(panel).forEach((f) => "mockClear" in f && f.mockClear()); });

describe("the reminder bar", () => {
  it("counts down and joins", async () => {
    const go = vi.spyOn(host, "openExternal").mockImplementation(() => undefined);
    await open(event());
    expect(screen.getByRole("alertdialog", { name: "Design review, in 5 min" })).toBeTruthy();
    await pass(MIN + 1000);
    expect(screen.getByRole("alertdialog", { name: "Design review, in 4 min" })).toBeTruthy();
    await press(/^Join/);
    expect(go).toHaveBeenCalledWith("https://meet.example/abc");
    expect(panel.hide).toHaveBeenCalled();
  });
  it("has no Join without a call, and waits when asked", async () => {
    await open(event({ conference: null }));
    expect(screen.queryByRole("button", { name: /^Join/ })).toBeNull();
    await press(/Remind me later/);
    await press(/in 10 min/);
    expect(panel.later).toHaveBeenCalledWith("e1", 10);
  });
  it("folds into a pill and comes back when the event starts, then leaves by itself", async () => {
    await open(event());
    await press(/Make it small/);
    await pass(500);
    expect(panel.small).toHaveBeenLastCalledWith(true);
    await pass(5 * MIN);
    expect(panel.small).toHaveBeenLastCalledWith(false);
    expect(panel.hide).not.toHaveBeenCalled();
    await pass(5 * MIN + 1000);
    await pass(250);
    expect(panel.hide).toHaveBeenCalled();
  });
  it("goes away when the event is gone", async () => {
    await open(null);
    expect(panel.hide).toHaveBeenCalled();
  });
});
