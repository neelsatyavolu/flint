import { FlintError } from "@flint/core/types";
import type { FlintApi, FlintEvent, ProjectGroup, ThreadId } from "@flint/core";
import { nextId, type MockState, type MThread } from "./state";

/** How long the pretend AI takes. */
const SORT_MS = 1400;

/** Stands in for the AI: a few words decide. */
function demoGroup(t: MThread, custom: boolean): ProjectGroup {
  const text = `${t.subject} ${t.messages[0]?.text ?? ""}`;
  const kind = /restaurant|dinner|omakase|izakaya|table for/i.test(text) ? "Dining"
    : /flight|boarding/i.test(text) ? "Flights" : /shinkansen|rail/i.test(text) ? "Trains"
    : /ryokan|hotel/i.test(text) ? "Lodging" : /ticket|tour|class/i.test(text) ? "Activities" : "Other";
  const category = custom && (kind === "Flights" || kind === "Trains") ? "Transportation" : custom && kind === "Lodging" ? "Other" : kind;
  return { category, subcategory: category === "Dining" ? /kyoto|tokyo|osaka/i.exec(text)?.[0] ?? null : null };
}

type Deps = {
  state: MockState;
  mutate: (ids: ThreadId[], fn: (t: MThread) => MThread) => { undoToken: string };
  changed: (ids: ThreadId[]) => void;
  emit: (e: FlintEvent) => void;
};

export function mockProjectApi({ state, mutate, changed, emit }: Deps): Pick<FlintApi, "setProject" | "createProject" | "renameProject" | "deleteProject" | "setProjectSort" | "moveToProjectCategory" | "renameProjectCategory"> {
  const free = (name: string, self?: number): string => {
    const clean = name.trim();
    if (!clean) throw new FlintError("invalid", "Give the project a name.");
    if (state.projects.some((p) => p.id !== self && p.name.toLowerCase() === clean.toLowerCase())) throw new FlintError("conflict", `There is already a project called "${clean}".`);
    return clean;
  };
  const one = (id: number) => {
    const project = state.projects.find((p) => p.id === id);
    if (!project) throw new FlintError("not_found", "That project no longer exists.");
    return project;
  };
  const patch = (id: number, p: Partial<MockState["projects"][number]>) => {
    state.projects = state.projects.map((x) => (x.id === id ? { ...x, ...p } : x));
    emit({ type: "projects" });
  };
  /** Sorts what has no category yet, after a pause like a real answer takes. */
  const sortSoon = (id: number, custom: boolean) => {
    patch(id, { sortState: "sorting" });
    setTimeout(() => {
      const waiting = (t: MThread) => t.projectId === id && !t.group;
      const ids = state.threads.filter(waiting).map((t) => t.id);
      state.threads = state.threads.map((t) => (waiting(t) ? { ...t, group: demoGroup(t, custom) } : t));
      patch(id, { categories: custom ? ["Activities", "Dining", "Transportation", "Other"] : ["Flights", "Trains", "Lodging", "Dining", "Activities", "Other"], sortState: "idle" });
      changed(ids);
    }, SORT_MS);
  };
  return {
    async setProject(ids, projectId) {
      const done = await mutate(ids, (t) => ({ ...t, projectId, group: undefined }));
      const project = state.projects.find((p) => p.id === projectId);
      if (project && project.sort !== "off") sortSoon(project.id, project.sort === "custom");
      return done;
    },
    async createProject(name) {
      const project = { id: nextId(state, "project"), name: free(name), sort: "off" as const, instructions: "", categories: [], sortState: "idle" as const };
      state.projects = [...state.projects, project];
      emit({ type: "projects" });
      return project;
    },
    async renameProject(id, name) {
      const project = { ...one(id), name: free(name, id) };
      state.projects = state.projects.map((p) => (p.id === id ? project : p));
      emit({ type: "projects" });
      return project;
    },
    async setProjectSort(id, { mode, instructions }) {
      one(id);
      if (mode === "custom" && !instructions.trim()) throw new FlintError("invalid", "Write how you want this project sorted.");
      state.threads = state.threads.map((t) => (t.projectId === id ? { ...t, group: undefined } : t));
      patch(id, { sort: mode, instructions: instructions.trim(), categories: [], sortState: mode === "off" ? "idle" : "sorting" });
      if (mode !== "off") sortSoon(id, mode === "custom");
      const { categories: _c, sortState: _s, ...project } = one(id);
      return project;
    },
    async moveToProjectCategory(id, ids, to) {
      const known = one(id).categories.find((c) => c.toLowerCase() === to.category.trim().toLowerCase());
      const category = known ?? to.category.trim();
      if (!category) throw new FlintError("invalid", "Give the category a name.");
      if (!known) patch(id, { categories: [...one(id).categories.filter((c) => c !== "Other"), category, "Other"] });
      return mutate(ids, (t) => ({ ...t, group: { category, subcategory: to.subcategory?.trim() || null } }));
    },
    async renameProjectCategory(id, from, name) {
      const clean = name.trim();
      if (!clean) throw new FlintError("invalid", "Give the category a name.");
      const inIt = (t: MThread) => t.projectId === id && t.group?.category === from.category && (from.subcategory === null || t.group.subcategory === from.subcategory);
      const done = mutate(state.threads.filter(inIt).map((t) => t.id), (t) => ({ ...t, group: from.subcategory === null ? { ...t.group!, category: clean } : { ...t.group!, subcategory: clean } }));
      if (from.subcategory === null) patch(id, { categories: [...new Set(one(id).categories.map((c) => (c === from.category ? clean : c)))] });
      return done;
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
