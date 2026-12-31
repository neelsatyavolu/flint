import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { AgentActivity } from "@flint/core";
import { flint } from "../../lib/api";
import { createMockApi } from "../../mock";
import { ToastProvider } from "../../ui";
import { AgentActivityView } from "./AgentActivityView";

const call = (id: number, over: Partial<AgentActivity>): AgentActivity => ({ id, at: Date.now() - id * 60_000, agent: "claude-code", method: "listThreads", summary: `Listed ${id}`, status: "ok", detail: {}, ...over });

afterEach(() => vi.restoreAllMocks());

describe("AgentActivityView", () => {
  it("shows a waiting send as the letter, and approves or denies it", async () => {
    const mock = createMockApi();
    const [waiting] = await mock.listAgentActivity({ status: "awaiting_approval" });
    vi.spyOn(flint, "listAgentActivity").mockResolvedValue([waiting!]);
    vi.spyOn(flint, "listScheduled").mockImplementation(() => mock.listScheduled());
    vi.spyOn(flint, "getDraft").mockImplementation((id) => mock.getDraft(id));
    const approve = vi.spyOn(flint, "approveSend").mockResolvedValue(undefined as never);
    render(<ToastProvider><AgentActivityView /></ToastProvider>);
    const card = await screen.findByRole("article", { name: waiting!.summary });
    expect(await within(card).findByText("To Nina Castellanos")).toBeTruthy();
    expect(within(card).getByRole("heading", { name: "Contract questions" })).toBeTruthy();
    await act(async () => { fireEvent.click(within(card).getByRole("button", { name: "Approve and send" })); });
    expect(approve).toHaveBeenLastCalledWith(expect.any(Number), true);
    await act(async () => { fireEvent.click(within(card).getByRole("button", { name: "Deny" })); });
    expect(approve).toHaveBeenLastCalledWith(expect.any(Number), false);
  });

  it("folds reads into one row, and names only what failed or was denied", async () => {
    vi.spyOn(flint, "listAgentActivity").mockImplementation(async (o) => (o?.status ? [] : [
      call(1, {}), call(2, {}), call(3, { method: "archive", summary: "Archived 3 threads" }), call(4, { method: "sendDraft", summary: "Tried to send", status: "denied" }),
    ]));
    vi.spyOn(flint, "listScheduled").mockResolvedValue([]);
    render(<ToastProvider><AgentActivityView /></ToastProvider>);
    const fold = await screen.findByRole("button", { name: /2 reads/ });
    expect(screen.queryByText("Listed 2")).toBeNull();
    fireEvent.click(fold);
    expect(screen.getByText("Listed 2")).toBeTruthy();
    expect(screen.getByText("Denied")).toBeTruthy();
    expect(screen.queryByText("Done")).toBeNull();
  });
});
