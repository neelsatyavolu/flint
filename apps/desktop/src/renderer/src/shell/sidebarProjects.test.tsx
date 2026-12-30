import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SidebarData } from "@flint/core";
import { MovePicker } from "../features/palette/MovePicker";
import { flint } from "../lib/api";
import { createMockApi } from "../mock";
import { AppContext, type AppData } from "../state/AppContext";
import { listStore } from "../state/listStore";
import { navStore } from "../state/nav";
import { item } from "../state/testFixtures";
import { ToastProvider } from "../ui";
import { THREADS_MIME } from "./NavItem";
import { Sidebar } from "./Sidebar";

const PLAIN = { sort: "off" as const, instructions: "", categories: [] as string[], sortState: "idle" as const };
const TRIP = { id: 7, name: "Japan trip", unread: 2, ...PLAIN };
const HOME = { id: 8, name: "Apartment", unread: 0, ...PLAIN };

async function mount(projects: SidebarData["projects"], ui: React.ReactNode) {
  const api = createMockApi({ now: Date.UTC(2026, 9, 25, 15) });
  const [accounts, sidebar, settings] = await Promise.all([api.listAccounts(), api.getSidebar(), api.getSettings()]);
  const data: AppData = { settings, updateSettings: async () => settings, accounts, refreshAccounts: vi.fn(), sidebar: { ...sidebar, projects }, narrow: false, selfAddresses: [] };
  return render(<ToastProvider><AppContext.Provider value={data}>{ui}</AppContext.Provider></ToastProvider>);
}

beforeEach(() => navStore.getState().go({ view: "inbox" }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Projects in the sidebar", () => {
  it("creates a project and opens it", async () => {
    const create = vi.spyOn(flint, "createProject").mockResolvedValue({ id: 9, name: "Lisbon", sort: "off", instructions: "" });
    await mount([], <Sidebar rail={false} />);
    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), { target: { value: "Lisbon" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(create).toHaveBeenCalledWith("Lisbon");
    expect(navStore.getState()).toMatchObject({ view: "project", projectId: 9 });
  });

  it("keeps the dialog open and explains when the name is taken", async () => {
    vi.spyOn(flint, "createProject").mockRejectedValue(new Error('There is already a project called "Japan trip".'));
    await mount([TRIP], <Sidebar rail={false} />);
    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), { target: { value: "Japan trip" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already a project");
    expect(screen.getByRole("dialog", { name: "New project" })).toBeTruthy();
  });

  it("opens a project, marks only it active, and files dropped conversations", async () => {
    const setProject = vi.spyOn(flint, "setProject").mockResolvedValue({ undoToken: "u" });
    await mount([HOME, TRIP], <Sidebar rail={false} />);
    const row = screen.getByRole("button", { name: "Japan trip, 2 unread" });
    fireEvent.click(row);
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "Apartment" }).getAttribute("aria-current")).toBeNull();
    fireEvent.drop(row.parentElement!, { dataTransfer: { types: [THREADS_MIME], getData: () => "[11, 12]" } });
    await waitFor(() => expect(setProject).toHaveBeenCalledWith([11, 12], 7));
  });

  it("deletes after confirming and leaves the deleted project's view", async () => {
    const del = vi.spyOn(flint, "deleteProject").mockResolvedValue(undefined);
    await mount([TRIP], <Sidebar rail={false} />);
    const row = screen.getByRole("button", { name: "Japan trip, 2 unread" });
    fireEvent.click(row);
    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Delete project" }));
    await waitFor(() => expect(navStore.getState().view).toBe("inbox"));
    expect(del).toHaveBeenCalledWith(7);
  });
});

describe("MovePicker with projects", () => {
  it("offers every project, and no removal, for search results", async () => {
    navStore.getState().go({ view: "project", projectId: 7 });
    navStore.getState().openSearch();
    navStore.getState().setSearch("hotel");
    navStore.getState().showOverlay("move", [11]);
    await mount([HOME, TRIP], <MovePicker />);
    expect(screen.getByRole("option", { name: "Japan trip" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Remove from Japan trip" })).toBeNull();
  });

  it("files under a project, and offers to remove from the open one", async () => {
    const setProject = vi.spyOn(flint, "setProject").mockResolvedValue({ undoToken: "u" });
    listStore.setState({ raw: [item(11)] });
    navStore.getState().showOverlay("move", [11]);
    const first = await mount([HOME, TRIP], <MovePicker />);
    fireEvent.click(screen.getByRole("option", { name: "Japan trip" }));
    await waitFor(() => expect(setProject).toHaveBeenCalledWith([11], 7));
    first.unmount();
    navStore.getState().go({ view: "project", projectId: 7 });
    navStore.getState().showOverlay("move", [11]);
    await mount([HOME, TRIP], <MovePicker />);
    expect(screen.queryByRole("option", { name: "Japan trip" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Remove from Japan trip" }));
    await waitFor(() => expect(setProject).toHaveBeenLastCalledWith([11], null));
  });
});
