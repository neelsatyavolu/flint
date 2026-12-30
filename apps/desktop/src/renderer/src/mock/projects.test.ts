import { describe, expect, it } from "vitest";
import { createMockApi } from "./api";

describe("mock projects", () => {
  it("hides read filed mail from the inbox, brings unread back, and releases it on delete", async () => {
    const api = createMockApi({ now: Date.UTC(2026, 9, 25, 15) });
    const inbox = async () => (await api.listThreads({ view: "inbox", limit: 200 })).items.map((i) => i.id);
    const id = (await inbox())[0]!;
    await api.markRead([id], true);
    const p = await api.createProject("Lisbon");
    await expect(api.createProject("lisbon")).rejects.toThrow(/already/);
    await api.setProject([id], p.id);
    expect(await inbox()).not.toContain(id);
    expect((await api.listThreads({ view: "project", projectId: p.id })).items.map((i) => i.id)).toEqual([id]);
    await api.markRead([id], false);
    expect(await inbox()).toContain(id);
    expect((await api.getSidebar()).projects.find((x) => x.id === p.id)).toMatchObject({ ...p, unread: 1 });
    await api.markRead([id], true);
    await api.deleteProject(p.id);
    expect(await inbox()).toContain(id);
  });
});
