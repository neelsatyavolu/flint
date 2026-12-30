import { tx } from "../db/open";
import { FlintError, type Project, type ProjectGroup, type ProjectId, type ProjectSortMode, type ThreadId } from "../types";
import type { SortableProject } from "../ai/projectSort";
import { parseJson, Sql } from "./sql";
import { NOT_TRASH_OR_SPAM } from "./threadViews";

const MAX_NAME = 80;
const MAX_INSTRUCTIONS = 2000;
const COLUMNS = "id, name, sort, instructions";

type GroupRow = ProjectGroup & { thread_id: ThreadId };

/** Projects: named groups of conversations, on this computer only. Membership is threads.project_id. */
export class ProjectsRepo {
  constructor(protected q: Sql) {}

  listProjects(): Project[] {
    return this.q.all<Project>(`SELECT ${COLUMNS} FROM projects ORDER BY name COLLATE NOCASE, id`);
  }

  createProject(name: string, now: number = Date.now()): Project {
    const clean = this.#cleanName(name);
    return { id: this.q.run("INSERT INTO projects (name, created_at) VALUES (?,?)", clean, now).lastInsertRowid, name: clean, sort: "off", instructions: "" };
  }

  renameProject(id: ProjectId, name: string): Project {
    this.requireProject(id);
    const clean = this.#cleanName(name, id);
    this.q.run("UPDATE projects SET name = ? WHERE id = ?", clean, id);
    return this.q.get<Project>(`SELECT ${COLUMNS} FROM projects WHERE id = ?`, id)!;
  }

  /** Forgets the groups made so far: every conversation is sorted again by the new choice. */
  setProjectSort(id: ProjectId, mode: ProjectSortMode, instructions: string): Project {
    this.requireProject(id);
    const clean = instructions.trim();
    if (mode === "custom" && !clean) throw new FlintError("invalid", "Write how you want this project sorted.");
    if (clean.length > MAX_INSTRUCTIONS) throw new FlintError("invalid", `Instructions can be up to ${MAX_INSTRUCTIONS} characters.`);
    return tx(this.q.db, () => {
      this.q.run("UPDATE projects SET sort = ?, instructions = ?, sort_revision = sort_revision + 1, categories_json = '[]' WHERE id = ?", mode, clean, id);
      this.q.run("DELETE FROM project_groups WHERE project_id = ?", id);
      return this.q.get<Project>(`SELECT ${COLUMNS} FROM projects WHERE id = ?`, id)!;
    });
  }

  /** Projects that sort, with what is in use so far. */
  sortableProjects(): SortableProject[] {
    return this.q.all<{ id: number; name: string; sort: SortableProject["mode"]; instructions: string; sort_revision: number; categories_json: string }>(
      "SELECT id, name, sort, instructions, sort_revision, categories_json FROM projects WHERE sort <> 'off' ORDER BY id",
    ).map((p) => ({
      id: p.id, name: p.name, mode: p.sort, instructions: p.instructions, revision: p.sort_revision, categories: parseJson<string[]>(p.categories_json, []),
      groups: this.q.all<ProjectGroup>("SELECT DISTINCT category, subcategory FROM project_groups WHERE project_id = ?", p.id),
    }));
  }

  unsortedThreads(id: ProjectId): ThreadId[] {
    return this.q.all<{ id: number }>(
      `SELECT t.id FROM threads t JOIN messages m ON m.thread_id = t.id
       WHERE t.project_id = ? AND m.draft = 0 AND ${NOT_TRASH_OR_SPAM}
         AND NOT EXISTS (SELECT 1 FROM project_groups g WHERE g.thread_id = t.id AND g.project_id = t.project_id)
       GROUP BY t.id ORDER BY MAX(m.date) DESC, t.id DESC`, id,
    ).map((t) => t.id);
  }

  /** Stores groups, unless the project's sorting changed since `project` was read. Returns the threads it filed. */
  saveProjectGroups(project: SortableProject, categories: string[], groups: ReadonlyMap<ThreadId, ProjectGroup>): ThreadId[] {
    return tx(this.q.db, () => {
      const current = this.q.run("UPDATE projects SET categories_json = ? WHERE id = ? AND sort <> 'off' AND sort_revision = ?", JSON.stringify(categories), project.id, project.revision);
      if (current.changes === 0) return [];
      return [...groups].flatMap(([threadId, g]) => this.q.run(
        `INSERT INTO project_groups (thread_id, project_id, category, subcategory) SELECT id, project_id, ?, ? FROM threads WHERE id = ? AND project_id = ?
         ON CONFLICT (thread_id) DO UPDATE SET project_id = excluded.project_id, category = excluded.category, subcategory = excluded.subcategory`,
        g.category, g.subcategory, threadId, project.id,
      ).changes ? [threadId] : []);
    });
  }

  projectGroups(id: ProjectId): Map<ThreadId, ProjectGroup> {
    const rows = this.q.all<GroupRow>(
      "SELECT g.thread_id, g.category, g.subcategory FROM project_groups g JOIN projects p ON p.id = g.project_id WHERE g.project_id = ? AND p.sort <> 'off'", id,
    );
    return new Map(rows.map((r) => [r.thread_id, { category: r.category, subcategory: r.subcategory }]));
  }

  /** Deletes the project, never its mail. Returns the threads that were in it. */
  deleteProject(id: ProjectId): ThreadId[] {
    return tx(this.q.db, () => {
      const threads = this.q.all<{ id: number }>("SELECT id FROM threads WHERE project_id = ?", id).map((t) => t.id);
      this.q.run("UPDATE threads SET project_id = NULL WHERE project_id = ?", id);
      this.q.run("DELETE FROM projects WHERE id = ?", id);
      return threads;
    });
  }

  requireProject(id: ProjectId): void {
    if (!this.q.get("SELECT 1 FROM projects WHERE id = ?", id)) throw new FlintError("not_found", "That project no longer exists.");
  }

  #cleanName(name: string, self: ProjectId | null = null): string {
    const clean = name.trim().replace(/\s+/g, " ");
    if (!clean) throw new FlintError("invalid", "Give the project a name.");
    if (clean.length > MAX_NAME) throw new FlintError("invalid", `Project names can be up to ${MAX_NAME} characters.`);
    if (this.q.get("SELECT 1 FROM projects WHERE name = ? COLLATE NOCASE AND id IS NOT ?", clean, self)) {
      throw new FlintError("conflict", `There is already a project called "${clean}".`);
    }
    return clean;
  }
}
