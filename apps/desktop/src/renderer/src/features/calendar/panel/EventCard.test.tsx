// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent } from "@flint/core";
import { DEFAULT_CALENDAR_SETTINGS } from "@flint/core/calendar/types";
import { DEFAULT_SETTINGS } from "@flint/core/store/settings";
import type { CardTarget } from "../../../../../preload/event-card";
import { flint } from "../../../lib/api";
import * as host from "../../../lib/host";
import { ToastProvider } from "../../../ui/Toast";
import { calendarStore, newDraft } from "../calendarStore";
import { CardWindow } from "./EventCard";

const start = Date.now() + 3 * 3_600_000;
let send: (t: CardTarget | null) => void = () => undefined;
const panel = { onCard: (cb: typeof send) => { send = cb; return () => undefined; }, fit: vi.fn(async () => ({ arrow: 90, side: "right" as const })), act: vi.fn(async () => undefined), open: vi.fn(async () => undefined) };
const event = { id: "e1", uid: "u1", calendarId: "c", title: "Design review", start, end: start + 3_600_000, allDay: false, startDate: null, endDate: null, location: null, description: null, status: "confirmed", alerts: null, busy: true, editable: true, repeats: false, yourResponse: null, conference: null, link: null, guests: [{ name: "Ana", address: "ana@x.example", response: "accepted", isYou: false, isOrganizer: true, optional: false }] } as unknown as CalendarEvent;
const calendar = { id: "c", sourceId: "s", sourceName: "Test", name: "Work", color: "#3b7de0", kind: "events", writable: true, canInvite: true, canMeet: false, visible: true, primary: true, provider: "google" };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const show = async (t: CardTarget | null) => { act(() => send(t)); await settle(); };

beforeEach(async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(host, "getHost").mockReturnValue({ panel } as never);
  vi.spyOn(flint, "listEvents").mockResolvedValue({ events: [event], reminders: [], problems: [], syncedAt: 1 });
  vi.spyOn(flint, "listCalendars").mockResolvedValue([calendar] as never);
  vi.spyOn(flint, "pendingInvitations").mockResolvedValue([]);
  vi.spyOn(flint, "getSettings").mockResolvedValue(DEFAULT_SETTINGS);
  calendarStore.setState({ events: [], loaded: null, ready: false });
  render(<ToastProvider><CardWindow /></ToastProvider>);
  await settle();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the card that goes with the menu bar panel", () => {
  it("shows an event, and leaves editing, deleting and mail to the other windows", async () => {
    await show({ kind: "event", id: "e1", start, y: 200 });
    expect(screen.getByRole("dialog", { name: "Design review" })).toBeTruthy();
    expect(panel.fit).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(panel.act.mock.calls).toEqual([["edit", "e1"], ["delete", "e1"]]);
    fireEvent.click(screen.getByRole("button", { name: "Email guests" }));
    expect(panel.open).toHaveBeenCalledWith("mail-guests", JSON.stringify({ to: [{ name: "Ana", address: "ana@x.example" }], subject: "Design review" }));
  });
  it("starts afresh each time it opens", async () => {
    await show({ kind: "event", id: "e1", start, y: 200 });
    fireEvent.click(screen.getByRole("button", { name: /^Alerts/ }));
    expect(screen.getByRole("heading", { name: "Alerts" })).toBeTruthy();
    await show(null);
    await show({ kind: "event", id: "e1", start, y: 200 });
    expect(screen.getByRole("heading", { name: "Design review" })).toBeTruthy();
  });
  it("closes when its event is gone", async () => {
    await show({ kind: "event", id: "other", start, y: 200 });
    expect(panel.act).toHaveBeenCalledWith("close", "other");
  });
  it("hands a new event to the panel to save", async () => {
    await show({ kind: "compose", draft: { ...newDraft({}, DEFAULT_CALENDAR_SETTINGS), calendarId: "c" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Lunch" } });
    fireEvent.click(screen.getByRole("button", { name: /Add event/ }));
    await settle();
    const [action, what] = panel.act.mock.calls.at(-1) as unknown as [string, string];
    expect([action, JSON.parse(what).draft.title]).toEqual(["save", "Lunch"]);
  });
});
