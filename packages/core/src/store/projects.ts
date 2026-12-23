import { tx } from "../db/open";
import { FlintError, type Project, type ProjectId, type ThreadId } from "../types";
import { Sql } from "./sql";

const MAX_NAME = 80;

/** Projects: named groups of conversations, on this computer only. Membership is threads.project_id. */
export class ProjectsRepo {
  constructor(protected q: Sql) {}

  listProjects(): Project[] {
    return this.q.all<Project>("SELECT id, name FROM projects ORDER BY name COLLATE NOCASE, id");
  }

  createProject(name: string, now: number = Date.now()): Project {
    const clean = this.#cleanName(name);
    return { id: this.q.run("INSERT INTO projects (name, created_at) VALUES (?,?)", clean, now).lastInsertRowid, name: clean };
  }

  renameProject(id: ProjectId, name: string): Project {
    this.requireProject(id);
    const clean = this.#cleanName(name, id);
    this.q.run("UPDATE projects SET name = ? WHERE id = ?", clean, id);
    return { id, name: clean };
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
