import { z } from "zod";
import type { FlintApi } from "../api";
import { inverseFlagged, inverseMove, inverseSeen } from "./actionOps";
import { blockedApi } from "./blocked";
import { categoriesApi } from "./categories";
import type { ServiceContext } from "./context";
import { deleteForeverApi } from "./deleteForever";
import { ensureRoleFolders } from "./roleFolders";
import { unsubscribe } from "./unsubscribe";
import type { ProjectSortSnapshot } from "../store/types";

export type ActionsApi = Pick<FlintApi,
  "markRead" | "setPinned" | "archive" | "trash" | "markSpam" | "moveToFolder" | "moveToInbox" | "snooze" | "unsnooze" |
  "setMuted" | "setCategory" | "setProject" | "createProject" | "renameProject" | "deleteProject" | "setProjectSort" | "moveToProjectCategory" | "renameProjectCategory" | "undo" | "deleteForever" | "emptyFolder" | "unsubscribe" | "blockSender" | "unblockSender" | "listBlocked">;

const threadIds = z.array(z.number().int().positive()).max(5000);
const projectIdSchema = z.number().int().positive();
const groupSchema = z.object({ category: z.string().max(200), subcategory: z.string().max(200).nullable() });
const projectSortSchema = z.object({ mode: z.enum(["off", "smart", "custom"]), instructions: z.string() });

export function actionsApi(ctx: ServiceContext): ActionsApi {
  const { store } = ctx;
  const run = ctx.optimistic.run;
  const move = inverseMove(store);
  const categories = categoriesApi(ctx);
  /** Category changes stay on this computer, so there is only the store to undo. */
  const recategorized = (label: string, projectSort: ProjectSortSnapshot): { undoToken: string } => {
    const undoToken = ctx.undo.register({ label, snapshot: { version: 1, threads: [], projectSort }, affected: [] });
    ctx.emit({ type: "projects" });
    ctx.optimistic.changed(ctx.optimistic.accountsOf(projectSort.groups.map((g) => g.threadId)));
    return { undoToken };
  };

  return {
    async markRead(ids, read) {
      const t = threadIds.parse(ids);
      return run({ label: read ? "mark as read" : "mark as unread", local: () => store.markRead(t, read), server: (a, l) => a.setSeen(l, read), op: { kind: "seen", arg: read }, inverse: inverseSeen });
    },

    async setPinned(ids, pinned) {
      const t = threadIds.parse(ids);
      return run({ label: pinned ? "pin" : "unpin", local: () => store.setPinned(t, pinned), server: (a, l) => a.setFlagged(l, pinned), op: { kind: "flagged", arg: pinned }, inverse: inverseFlagged });
    },

    async archive(ids) {
      const t = threadIds.parse(ids);
      return run({ label: "archive", local: () => store.moveThreads(t, { kind: "archive" }), server: (a, l) => a.archive(l), op: { kind: "archive" }, inverse: move });
    },

    async trash(ids) {
      const t = threadIds.parse(ids);
      ensureRoleFolders(ctx, t, "trash");
      return run({ label: "move to Trash", local: () => store.moveThreads(t, { kind: "trash" }), server: (a, l) => a.trash(l), op: { kind: "trash" }, inverse: move });
    },

    async markSpam(ids, spam) {
      const t = threadIds.parse(ids);
      if (spam) ensureRoleFolders(ctx, t, "spam");
      return run(spam
        ? { label: "mark as spam", local: () => store.moveThreads(t, { kind: "spam" }), server: (a, l) => a.spam(l), op: { kind: "spam" }, inverse: move }
        : { label: "mark as not spam", local: () => store.moveThreads(t, { kind: "inbox", keepProject: true }), server: (a, l) => a.unspam(l), op: { kind: "unspam" }, inverse: move });
    },

    async moveToFolder(ids, folderId) {
      const t = threadIds.parse(ids);
      return run({ label: "move", local: () => store.moveThreads(t, { kind: "folder", folderId }), server: (a, l) => a.moveToFolder(l, folderId), op: { kind: "move_folder", arg: folderId }, inverse: move });
    },

    async moveToInbox(ids) {
      const t = threadIds.parse(ids);
      return run({ label: "move to the inbox", local: () => store.moveThreads(t, { kind: "inbox" }), server: (a, l) => a.moveToInbox(l), op: { kind: "move_inbox" }, inverse: move });
    },

    async snooze(ids, until) {
      const t = threadIds.parse(ids);
      const out = await run({ label: "snooze", local: () => store.snooze(t, z.number().int().positive().parse(until)) });
      ctx.scheduler.poke();
      return out;
    },

    async unsnooze(ids) {
      const t = threadIds.parse(ids);
      const out = await run({ label: "unsnooze", local: () => store.unsnooze(t) });
      ctx.scheduler.poke();
      return out;
    },

    async setMuted(ids, muted) {
      const t = threadIds.parse(ids);
      return run({ label: muted ? "mute" : "unmute", local: () => store.setMuted(t, muted) });
    },

    async setProject(ids, projectId) {
      const t = threadIds.parse(ids);
      const project = projectIdSchema.nullable().parse(projectId);
      return run({ label: project === null ? "remove from the project" : "move to the project", local: () => store.setProject(t, project) });
    },

    async createProject(name) {
      const project = store.createProject(z.string().parse(name), ctx.now());
      ctx.emit({ type: "projects" });
      return project;
    },

    async renameProject(id, name) {
      const project = store.renameProject(projectIdSchema.parse(id), z.string().parse(name));
      ctx.emit({ type: "projects" });
      return project;
    },

    async deleteProject(id) {
      const threads = store.deleteProject(projectIdSchema.parse(id));
      ctx.emit({ type: "projects" });
      ctx.optimistic.changed(ctx.optimistic.accountsOf(threads));
    },

    async setProjectSort(id, sort) {
      const { mode, instructions } = projectSortSchema.parse(sort);
      const before = store.listProjects().find((p) => p.id === projectIdSchema.parse(id));
      // Trying again after a failure goes on from what is sorted; only a finished sort starts over.
      const retry = before?.sort === mode && before.instructions === instructions.trim() && ["failed", "no_ai"].includes(ctx.projectSorter.state(before.id));
      const project = retry ? before : store.setProjectSort(projectIdSchema.parse(id), mode, instructions);
      ctx.emit({ type: "projects" });
      ctx.projectSorter.restart(project.id);
      return project;
    },

    async moveToProjectCategory(id, ids, to) {
      return recategorized("move to the category", store.moveToCategory(projectIdSchema.parse(id), threadIds.parse(ids), groupSchema.parse(to)));
    },

    async renameProjectCategory(id, from, name) {
      return recategorized("rename the category", store.renameCategory(projectIdSchema.parse(id), groupSchema.parse(from), z.string().max(200).parse(name)));
    },

    async undo(token) {
      try {
        await ctx.optimistic.undo(token);
        ctx.emit({ type: "projects" });
      } catch (err) {
        categories.forget(token);
        throw err;
      }
      categories.onUndo(token);
      ctx.scheduler.poke();
    },

    setCategory: categories.api.setCategory,

    unsubscribe: (messageId) => unsubscribe(ctx, messageId),
    ...deleteForeverApi(ctx),
    ...blockedApi(ctx),
  };
}
