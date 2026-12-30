import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SidebarData } from "@flint/core";
import { flint } from "../../lib/api";
import { createMockApi } from "../../mock";
import { AppContext, type AppData } from "../../state/AppContext";
import { listStore } from "../../state/listStore";
import { navStore } from "../../state/nav";
import { item } from "../../state/testFixtures";
import { THREADS_MIME } from "../../shell/NavItem";
import { ToastProvider } from "../../ui";
import { MovePicker } from "../palette/MovePicker";
import { ThreadList } from "./ThreadList";

const g = (category: string, subcategory: string | null = null) => ({ group: { category, subcategory } });
const rows = [item(1, g("Dining", "Kyoto")), item(2, g("Dining")), item(3, g("Lodging")), item(4)];
const project = { id: 7, name: "Japan trip", sort: "smart", instructions: "", categories: ["Dining", "Lodging", "Other"], sortState: "idle", unread: 0 } as SidebarData["projects"][number];

async function mount(what: "list" | "picker") {
  const api = createMockApi({ now: Date.UTC(2026, 9, 25, 15) });
  const [accounts, sidebar, settings] = await Promise.all([api.listAccounts(), api.getSidebar(), api.getSettings()]);
  const data: AppData = { settings, updateSettings: async () => settings, accounts, refreshAccounts: () => undefined, sidebar: { ...sidebar, projects: [project] }, narrow: false, selfAddresses: [] };
  listStore.setState({ raw: rows, items: rows, hidden: [], bundles: [], status: "ready", stale: false, nextCursor: null, error: null, pageError: null, olderOnServer: false, serverSearch: "idle", queryKey: "p", categories: null });
  listStore.getState().setCategories(project.categories);
  render(<ToastProvider><AppContext.Provider value={data}>{what === "list" ? <ThreadList /> : <MovePicker />}</AppContext.Provider></ToastProvider>);
}

let move: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 900 });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 380 });
  navStore.getState().go({ view: "project", projectId: 7 });
  move = vi.spyOn(flint, "moveToProjectCategory").mockResolvedValue({ undoToken: "u" });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); listStore.getState().setCategories(null); });

const transfer = (ids: number[]) => ({ types: [THREADS_MIME], getData: () => JSON.stringify(ids), setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: "", dropEffect: "" });
/** jsdom has no layout: a section's place comes from the rows' own offsets, and the canvas sits at 0. */
const topOf = (key: string) => Number(/translateY\((\d+)px\)/.exec(document.querySelector<HTMLElement>(`[data-motion-key="${key}"]`)!.style.transform)![1]);
const dropOn = (key: string, ids: number[]) => {
  const el = document.querySelector(`[data-motion-key="${key}"]`)!;
  // jsdom has no DragEvent, so the pointer's place has to be put on by hand.
  const y = topOf(key) + 5;
  const send = (kind: "dragOver" | "drop") => {
    const e = createEvent[kind](el, { dataTransfer: transfer(ids) });
    Object.defineProperty(e, "clientY", { value: y });
    return fireEvent(el, e);
  };
  const over = send("dragOver");
  send("drop");
  return !over;
};

describe("moving mail between a project's categories", () => {
  it("drops on a heading or a row of the category, skipping what is already there", async () => {
    await mount("list");
    expect(dropOn("l:Lodging", [1, 3])).toBe(true);
    await waitFor(() => expect(move).toHaveBeenCalledWith(7, [1], { category: "Lodging", subcategory: null }));
    expect(dropOn("t2", [4])).toBe(true);
    await waitFor(() => expect(move).toHaveBeenLastCalledWith(7, [4], { category: "Dining", subcategory: null }));
  });

  it("does not take a drop on mail that is still to be sorted", async () => {
    await mount("list");
    expect(dropOn("l:Not sorted yet", [1])).toBe(false);
    expect(move).not.toHaveBeenCalled();
  });

  it("asks for a name when dropped on New category", async () => {
    await mount("list");
    fireEvent.dragStart(document.getElementById("row-t1")!, { dataTransfer: transfer([1]) });
    const strip = await screen.findByText("New category");
    fireEvent.drop(strip, { dataTransfer: transfer([1]) });
    fireEvent.change(await screen.findByLabelText("Category name"), { target: { value: "Dining / Osaka" } });
    fireEvent.click(screen.getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(move).toHaveBeenCalledWith(7, [1], { category: "Dining", subcategory: "Osaka" }));
    expect(screen.queryByText("New category")).toBeNull();
  });

  it("takes the first category of a project where nothing is sorted yet", async () => {
    await mount("list");
    act(() => listStore.getState().setCategories(null));
    fireEvent.dragStart(document.getElementById("row-t1")!, { dataTransfer: transfer([1]) });
    expect(await screen.findByText("New category")).toBeTruthy();
  });

  it("renames from the heading's menu, and says when that joins two", async () => {
    const rename = vi.spyOn(flint, "renameProjectCategory").mockResolvedValue({ undoToken: "u" });
    await mount("list");
    fireEvent.contextMenu(document.querySelector('[data-motion-key="l:Dining/Kyoto"]')!);
    expect(await screen.findByRole("menuitem", { name: "Rename Kyoto\u2026" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename Dining\u2026" }));
    const input = await screen.findByLabelText("Category name");
    fireEvent.change(input, { target: { value: "lodging" } });
    expect(screen.getByRole("button", { name: "Join" })).toBeTruthy();
    fireEvent.change(input, { target: { value: "Food" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(rename).toHaveBeenCalledWith(7, { category: "Dining", subcategory: null }, "Food"));
  });

  it("offers the categories in the move picker, and a new one from what is typed", async () => {
    await mount("picker");
    act(() => navStore.getState().showOverlay("move", [1]));
    expect(screen.getByRole("option", { name: "Dining" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Dining / Kyoto" })).toBeNull();
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "lodging" } });
    expect(screen.queryByRole("option", { name: /New category/ })).toBeNull();
    fireEvent.change(input, { target: { value: "Temples" } });
    fireEvent.click(screen.getByRole("option", { name: /New category/ }));
    await waitFor(() => expect(move).toHaveBeenCalledWith(7, [1], { category: "Temples", subcategory: null }));
  });
});
