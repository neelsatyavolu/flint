import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memorySecrets } from "../src/platform";
import { createFlintService, type FlintService } from "../src/service";
import type { FlintEvent } from "../src/types";

describe("projects over the service", () => {
  let service: FlintService;
  const events: FlintEvent["type"][] = [];
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), "flint-projects-"));
    service = await createFlintService({
      dataDir: dir, downloadsDir: dir, secrets: memorySecrets(), appVersion: "0.0.0-test",
      openExternal: async () => undefined, openPath: async () => undefined, notify: () => undefined,
    }, { dbPath: ":memory:" });
    service.subscribe((e) => events.push(e.type));
  });
  afterAll(() => service.stop());

  it("creates, renames and deletes, telling the sidebar each time", async () => {
    const p = await service.createProject("Japan trip");
    await service.renameProject(p.id, "Japan 2027");
    expect((await service.getSidebar()).projects).toEqual([{ id: p.id, name: "Japan 2027", unread: 0, sort: "off", instructions: "", categories: [], sortState: "idle" }]);
    await service.deleteProject(p.id);
    expect((await service.getSidebar()).projects).toEqual([]);
    expect(events).toEqual(["projects", "projects", "projects"]);
  });

  it("keeps how a project sorts, and waits for AI only when there is mail to sort", async () => {
    const p = await service.createProject("Osaka");
    await expect(service.setProjectSort(p.id, { mode: "custom", instructions: "  " })).rejects.toThrow(/how you want/);
    expect(await service.setProjectSort(p.id, { mode: "custom", instructions: " By city " })).toMatchObject({ sort: "custom", instructions: "By city" });
    expect((await service.getSidebar()).projects).toMatchObject([{ id: p.id, sort: "custom", sortState: "idle" }]);
    expect(await service.setProjectSort(p.id, { mode: "off", instructions: "By city" })).toMatchObject({ sort: "off", instructions: "By city" });
  });

  it("moves and renames categories only where there are some", async () => {
    const p = await service.createProject("Lisbon");
    await expect(service.moveToProjectCategory(p.id, [1], { category: "Dining", subcategory: null })).rejects.toThrow();
    await expect(service.renameProjectCategory(p.id, { category: "Dining", subcategory: null }, " ")).rejects.toThrow();
    await expect(service.moveToProjectCategory(p.id, [], { category: "Dining", subcategory: null })).rejects.toThrow();
  });

  it("rejects bad input", async () => {
    await expect(service.createProject(" ")).rejects.toThrow(/name/);
    await expect(service.setProject([1], 42)).rejects.toThrow(/no longer exists/);
    await expect(service.setProject([1], -1)).rejects.toThrow();
  });
});
