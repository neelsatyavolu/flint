import { FlintError } from "@flint/core/types";
import type { FlintApi, FlintEvent, ThreadId } from "@flint/core";
import { nextId, type MockState, type MThread } from "./state";

type Deps = {
  state: MockState;
  mutate: (ids: ThreadId[], fn: (t: MThread) => MThread) => { undoToken: string };
  changed: (ids: ThreadId[]) => void;
  emit: (e: FlintEvent) => void;
};

export function mockProjectApi({ state, mutate, changed, emit }: Deps): Pick<FlintApi, "setProject" | "createProject" | "renameProject" | "deleteProject"> {
  const free = (name: string, self?: number): string => {
    const clean = name.trim();
    if (!clean) throw new FlintError("invalid", "Give the project a name.");
    if (state.projects.some((p) => p.id !== self && p.name.toLowerCase() === clean.toLowerCase())) throw new FlintError("conflict", `There is already a project called "${clean}".`);
    return clean;
  };
  return {
    async setProject(ids, projectId) { return mutate(ids, (t) => ({ ...t, projectId })); },
    async createProject(name) {
      const project = { id: nextId(state, "project"), name: free(name) };
      state.projects = [...state.projects, project];
      emit({ type: "projects" });
      return project;
    },
    async renameProject(id, name) {
      const project = { id, name: free(name, id) };
      state.projects = state.projects.map((p) => (p.id === id ? project : p));
      emit({ type: "projects" });
      return project;
    },
    async deleteProject(id) {
      const ids = state.threads.filter((t) => t.projectId === id).map((t) => t.id);
      state.projects = state.projects.filter((p) => p.id !== id);
      state.threads = state.threads.map((t) => (t.projectId === id ? { ...t, projectId: null } : t));
      emit({ type: "projects" });
      changed(ids);
    },
  };
}
