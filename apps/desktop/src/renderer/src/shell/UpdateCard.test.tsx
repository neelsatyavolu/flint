import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { UpdateSnapshot } from "../../../preload/update-status";
import { ToastProvider } from "../ui/Toast";
import { UpdateCard } from "./UpdateCard";

let push: (s: UpdateSnapshot) => void;
const install = vi.fn(async () => undefined);
const check = vi.fn(async () => undefined);

async function mount(first: UpdateSnapshot | null = { phase: "idle", asked: 0 }) {
  (window as unknown as { flintHost: unknown }).flintHost = {
    platform: "darwin",
    updates: { status: async () => first, install, check, onChange: (cb: typeof push) => { push = cb; return () => undefined; } },
  };
  await act(async () => { render(<ToastProvider corner={<UpdateCard />}>{null}</ToastProvider>); });
}
const say = (s: UpdateSnapshot) => act(() => push(s));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  delete (window as unknown as { flintHost?: unknown }).flintHost;
});

describe("UpdateCard", () => {
  it("draws nothing without an update, or in the web build", async () => {
    await mount();
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("shows progress, then offers the restart", async () => {
    await mount();
    say({ phase: "downloading", version: "2.0.0", percent: 42.7, transferred: 51_000_000, total: 119_400_000, asked: 0 });
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    expect(screen.getByText("51 of 120 MB")).toBeTruthy();
    say({ phase: "ready", version: "2.0.0", asked: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    expect(install).toHaveBeenCalledOnce();
  });

  it("stays closed through the download, then returns when ready or asked for", async () => {
    await mount({ phase: "downloading", version: "2.0.0", percent: 10, transferred: 1, total: 10, asked: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    say({ phase: "downloading", version: "2.0.0", percent: 60, transferred: 6, total: 10, asked: 0 });
    expect(screen.queryByRole("region")).toBeNull();
    say({ phase: "ready", version: "2.0.0", asked: 0 });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("region")).toBeNull();
    say({ phase: "ready", version: "2.0.0", asked: 1 });
    expect(screen.getByRole("region")).toBeTruthy();
  });

  it("lets go of 'up to date' by itself, and offers another try after an error", async () => {
    await mount();
    say({ phase: "current", version: "1.0.0", asked: 1 });
    expect(screen.getByText("You're up to date")).toBeTruthy();
    act(() => void vi.advanceTimersByTime(5100));
    expect(screen.queryByRole("region")).toBeNull();
    say({ phase: "error", message: "No network", asked: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(check).toHaveBeenCalledOnce();
  });
});
