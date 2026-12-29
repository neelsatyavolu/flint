import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { flint } from "../../../lib/api";
import { ToastProvider } from "../../../ui";
import { SettingsProvider } from "../settingsStore";
import { AgentsSection } from "./AgentsSection";

afterEach(() => vi.restoreAllMocks());

describe("AgentsSection", () => {
  it("adds and removes agents that send without asking, only while sending is on ask", async () => {
    const update = vi.spyOn(flint, "updateSettings");
    render(<ToastProvider><SettingsProvider><AgentsSection /></SettingsProvider></ToastProvider>);
    const add = await screen.findByRole("combobox", { name: "Add an agent that sends without asking" });
    await screen.findByRole("option", { name: "claude-code" });
    expect(screen.queryByRole("option", { name: "cli" })).toBeNull();

    fireEvent.change(add, { target: { value: "claude-code" } });
    await waitFor(() => expect(update).toHaveBeenCalledWith({ agents: { sendWithoutAsking: ["claude-code"] } }));
    const remove = await screen.findByRole("button", { name: "Remove claude-code" });
    expect(screen.queryByRole("option", { name: "claude-code" })).toBeNull();

    fireEvent.click(remove);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ agents: { sendWithoutAsking: [] } }));

    fireEvent.change(screen.getByRole("combobox", { name: "Sending mail" }), { target: { value: "deny" } });
    await waitFor(() => expect(screen.queryByText("Send without asking")).toBeNull());
  });
});
