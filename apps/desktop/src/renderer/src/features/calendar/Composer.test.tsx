// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarInfo } from "@flint/core";
import { ToastProvider } from "../../ui/Toast";
import { newDraft, type EventDraft } from "./calendarStore";
import { Composer } from "./Composer";
import { at } from "./dates";

const calendar = (p: Partial<CalendarInfo>): CalendarInfo => ({ id: "work", sourceId: "g", sourceName: "a@b.c", provider: "google", kind: "events", name: "Work", color: "#3b7de0", visible: true, writable: true, canInvite: true, canMeet: true, isPrimary: true, ...p }) as CalendarInfo;
const calendars = [calendar({}), calendar({ id: "home", name: "Home", canInvite: false, canMeet: false }), calendar({ id: "todo", name: "To do", kind: "reminders" })];
const prefs = { defaultCalendarId: null, defaultMinutes: 30 };
const onSave = vi.fn(async (_d: EventDraft, _notify: boolean) => true);
const onRemind = vi.fn();
const onClose = vi.fn();
function Host({ from = {} }: { from?: Parameters<typeof newDraft>[0] }) {
  const [draft, setDraft] = useState(() => newDraft({ calendarId: "work", ...from }, prefs));
  return <ToastProvider><Composer usualAlerts={[5]} draft={draft} calendars={calendars} first={0} onChange={(p) => setDraft((d) => ({ ...d, ...p }))} onSave={onSave} onRemind={onRemind} onClose={onClose} /></ToastProvider>;
}
const line = () => screen.getByRole("textbox", { name: "Title" });
const type = (value: string) => fireEvent.change(line(), { target: { value } });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("the event card", () => {
  it("fills in from the line, and takes it back when the words go", () => {
    render(<Host />);
    type("Coffee @Blue Bottle /home");
    expect(screen.getByRole("button", { name: "Place: Blue Bottle" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Calendar: Home" })).toBeTruthy();
    type("Coffee");
    expect(screen.getByRole("button", { name: "Place" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Calendar: Work" })).toBeTruthy();
  });
  it("keeps what was set by hand", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "Place" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Place" }), { target: { value: "Room 4" } });
    type("Review @Lobby");
    expect(screen.getByRole("button", { name: "Place: Room 4" })).toBeTruthy();
  });
  it("saves the title without the words it used, on Return", () => {
    render(<Host from={{ start: at("2027-02-03", 600) }} />);
    type("Lunch 1pm at Tartine with sam@example.com");
    fireEvent.keyDown(line(), { key: "Enter" });
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ title: "Lunch", start: at("2027-02-03", 780), location: "Tartine", guests: [expect.objectContaining({ address: "sam@example.com" })] }), true);
  });
  it("can leave the guests without a mail, and stops where nobody can be invited", () => {
    render(<Host />);
    type("Lunch with sam@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Email the guests" }));
    fireEvent.click(screen.getByRole("button", { name: /^Add event/ }));
    expect(onSave.mock.calls[0]![1]).toBe(false);
    type("Lunch with sam@example.com /home");
    expect(screen.getByRole("alert").textContent).toContain("can't send invitations");
    fireEvent.click(screen.getByRole("button", { name: "Use Work" }));
    expect(screen.getByRole("button", { name: "Calendar: Work" })).toBeTruthy();
  });
  it("keeps a day picked by hand while the line gives the time", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: /^Date/ }));
    const day = screen.getAllByRole("button").find((b) => /-15$/.test(b.dataset.day ?? ""))!;
    fireEvent.click(day);
    type("Lunch 3pm");
    fireEvent.keyDown(line(), { key: "Enter" });
    expect(onSave.mock.calls[0]![0]).toMatchObject({ title: "Lunch", start: at(day.dataset.day!, 900) });
  });
  it("does not read a title that came with the draft", () => {
    render(<Host from={{ title: "Plan for March 3" }} />);
    type("Plan for March 3 at noon");
    fireEvent.keyDown(line(), { key: "Enter" });
    expect(onSave.mock.calls[0]![0].title).toBe("Plan for March 3 at noon");
  });
  it("adds a reminder, with a time only when one was given", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("radio", { name: "Reminder" }));
    type("Call the bank");
    fireEvent.keyDown(line(), { key: "Enter" });
    expect(onRemind).toHaveBeenCalledWith({ calendarId: "todo", title: "Call the bank", due: null, dueHasTime: false }, expect.objectContaining({ title: "Call the bank", listId: "todo" }));
  });
  it("closes on Escape and never saves an empty line", () => {
    render(<Host />);
    fireEvent.keyDown(line(), { key: "Enter" });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(line(), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
