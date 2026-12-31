import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReceiptRecipient, TrackedMessage } from "@flint/core";
import { flint } from "../../lib/api";
import { navStore } from "../../state/nav";
import { receiptHeadline } from "../../state/receiptText";
import { ToastProvider } from "../../ui";
import { ReceiptsView } from "./ReceiptsView";

const NOW = new Date(2026, 11, 30, 12).getTime();
const HOUR = 3_600_000;
const person = (name: string, over: Partial<ReceiptRecipient> = {}): ReceiptRecipient => ({
  email: `${name.toLowerCase()}@x.com`, name, status: "sent", firstOpenAt: null, lastOpenAt: null, openCount: 0, repliedAt: null, note: null, possiblyForwarded: false, ...over,
});
const elena = person("Elena", { status: "opened", firstOpenAt: NOW - HOUR, lastOpenAt: NOW, openCount: 2 });
const tracked: TrackedMessage = {
  trackedId: 1, accountId: "a", threadId: 77, subject: "Proposal", sentAt: NOW - 2 * HOUR,
  summary: { opened: 1, total: 2, status: "opened", lastOpenAt: NOW }, recipients: [elena, person("Marcus")],
};

afterEach(() => vi.restoreAllMocks());

describe("receiptHeadline", () => {
  const one = (r: ReceiptRecipient, opened = 0) => receiptHeadline({ summary: { opened, total: 1, status: r.status, lastOpenAt: null }, recipients: [r] }, NOW);
  it("says what is known in a few words", () => {
    expect(one(person("A"))).toBe("Not opened");
    expect(one(person("A", { status: "unknowable" }))).toBe("Can't confirm");
    expect(one(person("A", { status: "opened", firstOpenAt: NOW - HOUR }), 1)).toBe("Opened 11:00 AM");
    expect(one(person("A", { status: "replied", repliedAt: NOW }), 1)).toBe("Replied 12:00 PM");
    expect(receiptHeadline(tracked, NOW)).toBe("Opened by 1 of 2");
  });
});

describe("ReceiptsView", () => {
  it("opens a row to each person once, with their opens under them, and links to the conversation", async () => {
    vi.spyOn(flint, "listTracked").mockResolvedValue([tracked]);
    vi.spyOn(flint, "getReceipt").mockResolvedValue({
      trackedId: 1, sentAt: tracked.sentAt, recipients: tracked.recipients,
      events: [NOW - HOUR, NOW].map((at) => ({ at, email: "Elena@x.com", kind: "open" as const, client: "Gmail", device: "iPhone", location: null, counted: true })),
    });
    const openThread = vi.spyOn(navStore.getState(), "openThread").mockImplementation(() => undefined);
    render(<ToastProvider><ReceiptsView /></ToastProvider>);
    const row = await screen.findByRole("button", { name: /Proposal/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    const person = (await screen.findByText("Opened 2 times")).closest("li")!;
    expect(within(person).getByText("Elena")).toBeTruthy();
    expect(within(person).getAllByText("Opened · Gmail · iPhone")).toHaveLength(2);
    expect(screen.getByText("No open detected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open conversation" }));
    expect(openThread).toHaveBeenCalledWith(77, { fromOutside: true });
  });
});
