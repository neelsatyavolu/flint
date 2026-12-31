import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { Account, SyncStatus } from "@flint/core";
import { flint } from "../../lib/api";
import { AppContext } from "../../state/AppContext";
import { ToastProvider } from "../../ui";
import { useComposers } from "../compose/composerStore";
import { GetSetUp } from "./GetSetUp";

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as { flintHost?: unknown }).flintHost;
});

async function mount(sync: Partial<SyncStatus> = {}, patch: Partial<Account> = {}) {
  const [settings, accounts, sidebar] = await Promise.all([flint.getSettings(), flint.listAccounts(), flint.getSidebar()]);
  const account = { ...accounts[0]!, ...patch };
  const onDone = vi.fn();
  const updateSettings = vi.fn(async () => settings);
  const row = { ...sidebar.accounts[0]!, account, sync: { accountId: account.id, state: "idle" as const, ...sync } };
  render(
    <ToastProvider>
      <AppContext.Provider value={{ settings, updateSettings, accounts: [account], refreshAccounts: vi.fn(), narrow: false, selfAddresses: [], sidebar: { ...sidebar, accounts: [row] } }}>
        <GetSetUp onDone={onDone} />
      </AppContext.Provider>
    </ToastProvider>,
  );
  await screen.findByText("AI on this Mac");
  return { onDone, updateSettings, account };
}

describe("GetSetUp", () => {
  it("shows how much mail has arrived, and never blocks the inbox", async () => {
    const { onDone } = await mount({ state: "syncing", progress: { done: 30, total: 120 } });
    const bar = screen.getByRole("progressbar", { name: "Mail downloaded" }) as HTMLProgressElement;
    expect([bar.value, bar.max]).toEqual([30, 120]);
    fireEvent.click(screen.getByRole("button", { name: "Open inbox" }));
    expect(onDone).toHaveBeenCalled();
  });

  it("counts an account that has not synced yet as arriving, and says when mail is here", async () => {
    await mount({ lastSyncAt: undefined });
    expect(screen.getByText(/is on its way/)).toBeTruthy();
  });

  it("says when the mail is here", async () => {
    await mount({ lastSyncAt: 1 });
    expect(screen.getByText(/Your recent mail is here/)).toBeTruthy();
  });

  it("says when the server can't be reached", async () => {
    const { account } = await mount({ state: "offline" });
    expect(screen.getByText(new RegExp(`can't reach ${account.email}`))).toBeTruthy();
  });

  it("turns on this Mac's AI and the menu bar calendar", async () => {
    const use = vi.spyOn(flint, "aiUseOnDevice");
    const { updateSettings } = await mount();
    fireEvent.click(screen.getByRole("switch", { name: "AI on this Mac" }));
    await waitFor(() => expect(use).toHaveBeenCalledWith(true));
    fireEvent.click(screen.getByRole("switch", { name: "Calendar in the menu bar" }));
    expect(updateSettings).toHaveBeenCalledWith({ calendar: { menuBar: true } });
  });

  it("makes Penfold the default mail app, and leaves the row out where it can't", async () => {
    let taken = false;
    (window as { flintHost?: unknown }).flintHost = { platform: "darwin", mailLinks: { taken: async () => taken, take: async () => { taken = true; } }, onMenu: () => () => {} };
    await mount();
    fireEvent.click(await screen.findByRole("button", { name: "Make default" }));
    expect(await screen.findByText("Done")).toBeTruthy();
  });

  it("connects Google Calendar for a Google sign-in that doesn't cover it yet", async () => {
    const list = vi.spyOn(flint, "listCalendarAccounts").mockResolvedValue([]);
    const add = vi.spyOn(flint, "addGoogleCalendarAccount").mockImplementation(async (o) => {
      list.mockResolvedValue([{ addresses: [o!.loginHint!] } as never]);
      return {} as never;
    });
    const { account } = await mount({}, { provider: "gmail", authKind: "oauth_google", calendarScope: false });
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    await waitFor(() => expect(add).toHaveBeenCalledWith({ loginHint: account.email }));
    await waitFor(() => expect(screen.queryByText("Google Calendar")).toBeNull());
  });

  it("opens the message an email link asks for, and the inbox behind it", async () => {
    let send: (action: string, arg?: string) => void = () => {};
    (window as { flintHost?: unknown }).flintHost = { platform: "darwin", onMenu: (cb: typeof send) => { send = cb; return () => {}; } };
    const { onDone } = await mount();
    act(() => send("mailto", JSON.stringify({ to: [{ name: "", address: "a@b.co" }], cc: [], bcc: [], subject: "Hi", html: "One" })));
    expect(renderHook(() => useComposers()).result.current.at(-1)?.init).toMatchObject({ mode: "new", to: [{ address: "a@b.co" }], subject: "Hi", html: "One" });
    expect(onDone).toHaveBeenCalled();
  });

  it("offers Spark's signatures only when there are some", async () => {
    vi.spyOn(flint, "findSparkSignatures").mockResolvedValue(null);
    await mount();
    expect(screen.queryByText("Signatures from Spark")).toBeNull();
    expect(screen.queryByText("Default mail app")).toBeNull();
  });
});
