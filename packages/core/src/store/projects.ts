import { tx } from "../db/open";
import { FlintError, type Project, type ProjectGroup, type ProjectId, type ProjectSortMode, type ThreadId } from "../types";
import type { SortableProject } from "../ai/projectSort";
import { cleanCategory, OTHER, renamed, sameName, type CategoryRename } from "../projectNames";
import { chunks, parseJson, Sql } from "./sql";
import { NOT_TRASH_OR_SPAM } from "./threadViews";
import type { ProjectSortSnapshot } from "./types";

const MAX_NAME = 80;
const MAX_INSTRUCTIONS = 2000;
/** Of what the user filed themselves, how many conversations the sorter is shown as examples. */
const EXAMPLES = 10;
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

  /**
   * Forgets the groups made so far: every conversation is sorted again by the new choice. What the user filed themselves
   * stays, and so do names they changed unless the instructions are different now.
   */
  setProjectSort(id: ProjectId, mode: ProjectSortMode, instructions: string): Project {
    this.requireProject(id);
    const clean = instructions.trim();
    if (mode === "custom" && !clean) throw new FlintError("invalid", "Write how you want this project sorted.");
    if (clean.length > MAX_INSTRUCTIONS) throw new FlintError("invalid", `Instructions can be up to ${MAX_INSTRUCTIONS} characters.`);
    return tx(this.q.db, () => {
      this.q.run("DELETE FROM project_groups WHERE project_id = ? AND manual = 0", id);
      const kept = this.q.all<{ category: string }>("SELECT DISTINCT category FROM project_groups WHERE project_id = ? AND category <> ? ORDER BY category", id, OTHER).map((g) => g.category);
      this.q.run(
        `UPDATE projects SET renames_json = CASE WHEN sort = ? AND instructions = ? THEN renames_json ELSE '[]' END,
           sort = ?, instructions = ?, sort_revision = sort_revision + 1, categories_json = ? WHERE id = ?`,
        mode, clean, mode, clean, JSON.stringify(kept.length ? [...kept, OTHER] : []), id,
      );
      return this.q.get<Project>(`SELECT ${COLUMNS} FROM projects WHERE id = ?`, id)!;
    });
  }

  /** Projects that sort, with what is in use so far. */
  sortableProjects(): SortableProject[] {
    return this.q.all<{ id: number; name: string; sort: SortableProject["mode"]; instructions: string; sort_revision: number; categories_json: string; renames_json: string }>(
      "SELECT id, name, sort, instructions, sort_revision, categories_json, renames_json FROM projects WHERE sort <> 'off' ORDER BY id",
    ).map((p) => ({
      id: p.id, name: p.name, mode: p.sort, instructions: p.instructions, revision: p.sort_revision, categories: parseJson<string[]>(p.categories_json, []),
      groups: this.q.all<ProjectGroup>("SELECT DISTINCT category, subcategory FROM project_groups g WHERE g.project_id = ? AND EXISTS (SELECT 1 FROM threads t WHERE t.id = g.thread_id AND t.project_id = g.project_id)", p.id),
      renames: parseJson<CategoryRename[]>(p.renames_json, []),
      placed: this.q.all<ProjectGroup & { subject: string }>(
        `SELECT t.subject, g.category, g.subcategory FROM project_groups g JOIN threads t ON t.id = g.thread_id AND t.project_id = g.project_id
         WHERE g.project_id = ? AND g.manual = 1 ORDER BY t.last_date DESC LIMIT ${EXAMPLES}`, p.id),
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
         ON CONFLICT (thread_id) DO UPDATE SET project_id = excluded.project_id, category = excluded.category, subcategory = excluded.subcategory, manual = 0
         WHERE project_groups.manual = 0 OR project_groups.project_id <> excluded.project_id`,
        g.category, g.subcategory, threadId, project.id,
      ).changes ? [threadId] : []);
    });
  }

  /** Files conversations of a sorted project under a category, new or in use. The sorter leaves them there. */
  moveToCategory(id: ProjectId, threadIds: ThreadId[], to: ProjectGroup): ProjectSortSnapshot {
    return tx(this.q.db, () => {
      const { categories, pairs, renames } = this.#sorted(id);
      const category = this.#categoryName(to.category, categories);
      const wanted = cleanCategory(to.subcategory ?? "");
      const subcategory = !wanted || category === OTHER || sameName(wanted, category) ? null
        : pairs.find((g) => g.category === category && g.subcategory !== null && sameName(g.subcategory, wanted))?.subcategory ?? wanted;
      const mine = chunks([...new Set(threadIds)]).flatMap((part) =>
        this.q.all<{ id: number }>(`SELECT id FROM threads WHERE project_id = ? AND id IN (${Sql.marks(part.length)})`, id, ...part).map((t) => t.id));
      if (mine.length === 0) throw new FlintError("invalid", "Those conversations are not in this project.");
      const before = this.#snapshotSort(id, mine);
      for (const threadId of mine) this.#file(threadId, id, { category, subcategory });
      // A name the user brings back means what it says again.
      this.#saveNames(id, categories.includes(category) ? categories : [...categories.filter((c) => c !== OTHER), category, OTHER],
        renames.filter((r) => !(r.from.subcategory === null && sameName(r.from.category, category))));
      return before;
    });
  }

  /** Renames a category, or a subcategory when `from` has one. A name already in use joins the two. Later mail follows. */
  renameCategory(id: ProjectId, from: ProjectGroup, name: string): ProjectSortSnapshot {
    return tx(this.q.db, () => {
      const { categories, pairs, renames } = this.#sorted(id);
      if (from.category === OTHER) throw new FlintError("invalid", `"${OTHER}" can't be renamed.`);
      const taken = pairs.find((g) => g.category === from.category && g.subcategory !== null && sameName(g.subcategory, cleanCategory(name)) && g.subcategory !== from.subcategory);
      const to = from.subcategory === null ? this.#categoryName(name, categories.filter((c) => c !== from.category)) : taken?.subcategory ?? cleanCategory(name);
      if (!to) throw new FlintError("invalid", "Give the category a name.");
      const rows = this.q.all<GroupRow>(
        `SELECT thread_id, category, subcategory FROM project_groups WHERE project_id = ? AND category = ? AND (? IS NULL OR subcategory = ?)`, id, from.category, from.subcategory, from.subcategory);
      if (rows.length === 0) throw new FlintError("not_found", "That category no longer exists.");
      const before = this.#snapshotSort(id, rows.map((r) => r.thread_id));
      const rename: CategoryRename = { from: { category: from.category, subcategory: from.subcategory }, to };
      for (const r of rows) {
        const g = renamed([rename], r);
        this.q.run("UPDATE project_groups SET category = ?, subcategory = ? WHERE thread_id = ?", g.category, g.subcategory, r.thread_id);
      }
      const names = from.subcategory !== null ? categories
        : categories.includes(to) ? categories.filter((c) => c !== from.category)
        : categories.map((c) => (c === from.category ? to : c));
      this.#saveNames(id, names, [...renames, rename]);
      return before;
    });
  }

  /** Puts back what a move or a rename changed, names too unless the project is sorted another way by now. */
  restoreSort(s: ProjectSortSnapshot): ThreadId[] {
    this.q.run(
      "UPDATE projects SET categories_json = ?, renames_json = ?, sort_revision = sort_revision + 1 WHERE id = ? AND sort = ? AND instructions = ?",
      s.categories, s.renames, s.id, s.sort, s.instructions);
    const here = s.groups.filter((g) => this.q.get("SELECT 1 FROM threads WHERE id = ? AND project_id = ?", g.threadId, s.id));
    for (const { threadId, group } of here) {
      if (group) this.#file(threadId, s.id, group, group.manual);
      else this.q.run("DELETE FROM project_groups WHERE thread_id = ?", threadId);
    }
    // A category made since then still has mail in it.
    const now = this.sortableProjects().find((p) => p.id === s.id);
    const missing = [...new Set(now?.groups.map((g) => g.category))].filter((c) => c !== OTHER && !now!.categories.includes(c));
    if (now && missing.length) this.q.run("UPDATE projects SET categories_json = ? WHERE id = ?", JSON.stringify([...now.categories.filter((c) => c !== OTHER), ...missing, OTHER]), s.id);
    return here.map((g) => g.threadId);
  }

  #file(threadId: ThreadId, id: ProjectId, g: ProjectGroup, manual = 1): void {
    this.q.run("INSERT OR REPLACE INTO project_groups (thread_id, project_id, category, subcategory, manual) VALUES (?,?,?,?,?)", threadId, id, g.category, g.subcategory, manual);
  }

  #sorted(id: ProjectId): { categories: string[]; pairs: ProjectGroup[]; renames: CategoryRename[] } {
    this.requireProject(id);
    const project = this.sortableProjects().find((p) => p.id === id);
    if (!project) throw new FlintError("invalid", "This project isn't sorted into categories.");
    return { categories: project.categories.length ? project.categories : [OTHER], pairs: project.groups, renames: project.renames };
  }

  /** Known spelling first, so "dining" joins "Dining". */
  #categoryName(raw: string, categories: string[]): string {
    const name = cleanCategory(raw);
    if (!name) throw new FlintError("invalid", "Give the category a name.");
    return categories.find((c) => sameName(c, name)) ?? (sameName(name, OTHER) ? OTHER : name);
  }

  /** An answer the model is working on was asked with the old names, so it no longer counts. */
  #saveNames(id: ProjectId, categories: string[], renames: CategoryRename[]): void {
    this.q.run("UPDATE projects SET categories_json = ?, renames_json = ?, sort_revision = sort_revision + 1 WHERE id = ?", JSON.stringify(categories), JSON.stringify(renames), id);
  }

  #snapshotSort(id: ProjectId, threadIds: ThreadId[]): ProjectSortSnapshot {
    const p = this.q.get<{ sort: string; instructions: string; categories_json: string; renames_json: string }>("SELECT sort, instructions, categories_json, renames_json FROM projects WHERE id = ?", id)!;
    return {
      id, sort: p.sort, instructions: p.instructions, categories: p.categories_json, renames: p.renames_json,
      groups: threadIds.map((threadId) => ({
        threadId,
        group: this.q.get<{ category: string; subcategory: string | null; manual: number }>("SELECT category, subcategory, manual FROM project_groups WHERE thread_id = ? AND project_id = ?", threadId, id) ?? null,
      })),
    };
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
