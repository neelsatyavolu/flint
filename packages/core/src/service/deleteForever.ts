import { z } from "zod";
import type { FlintApi } from "../api";
import { logger } from "../log";
import type { MessageLocation } from "../store/types";
import { FlintError, type AccountId, type Folder, type ThreadId } from "../types";
import type { ServiceContext } from "./context";

const log = logger("service.delete");
const OFFLINE = "Couldn't reach the mail server, so nothing was deleted. Try again when you're online.";

/**
 * Deleting for good. There is no undo, so nothing is queued or shown early: the server deletes first, and mail leaves
 * this computer only once it is gone there.
 */
export function deleteForeverApi(ctx: ServiceContext): Pick<FlintApi, "deleteForever" | "emptyFolder"> {
  const { store } = ctx;
  const gone = (accountId: AccountId, threadIds: ThreadId[]) => ctx.emit({ type: "mail_changed", accountId, threadIds: [...new Set(threadIds)] });

  /** Mail the user already took out of this folder that the server still has in it. Emptying would destroy it. */
  const leaving = (folder: Folder): number[] => stillIn(folder, store.listPendingOps(folder.accountId)
    .filter((p) => p.kind !== "seen" && p.kind !== "flagged").flatMap((p) => p.messageIds));
  const stillIn = (folder: Folder, ids: number[]): number[] => store.getMessageLocations(ids).filter((l) => l.folderId === folder.id).map((l) => l.messageRowId);

  /** Sent copies of a send-only account that are in this folder here; on a server they never left Sent. */
  const sentCopiesIn = (role: "trash" | "spam"): MessageLocation[] =>
    store.listAccounts().filter((a) => a.sendOnly).flatMap((a) => {
      const folder = store.getFolderByRole(a.id, role);
      return folder ? store.getMessageLocations(store.listFolderMessageIds(folder.id)) : [];
    });

  const sendOnly = (accountId: AccountId): boolean => store.requireAccount(accountId).sendOnly;
  /** Conversations with mail still waiting to move on its server. Their sent copies are not deleted ahead of the rest. */
  const moving = (): Set<ThreadId> => new Set(store.getMessageLocations(store.listPendingOps().filter((p) => p.kind !== "seen" && p.kind !== "flagged").flatMap((p) => p.messageIds)).map((l) => l.threadId));

  return {
    async deleteForever(rawIds) {
      const ids = z.array(z.number().int().positive()).min(1).max(5000).parse(rawIds);
      const locs = store.getThreadLocations(ids).filter((l) => l.folderRole === "trash" || l.folderRole === "spam");
      const waiting = moving();
      const wanted = new Set(ids.filter((id) => !waiting.has(id)));
      for (const l of [...sentCopiesIn("trash"), ...sentCopiesIn("spam")]) if (wanted.has(l.threadId) && !locs.some((x) => x.messageRowId === l.messageRowId)) locs.push(l);
      if (locs.length === 0) throw new FlintError("invalid", "This mail is still on its way to Trash. Try again in a moment.");
      const byAccount = new Map<AccountId, MessageLocation[]>();
      for (const l of locs) byAccount.set(l.accountId, [...(byAccount.get(l.accountId) ?? []), l]);
      let deleted = 0;
      let problem: string | null = null;
      const kept = new Set<ThreadId>();
      // Sent copies go last, and only from conversations whose other mail is gone.
      const order = [...byAccount].sort(([a], [b]) => Number(sendOnly(a)) - Number(sendOnly(b)));
      for (const [accountId, group] of order) {
        if (sendOnly(accountId)) {
          const copies = group.filter((l) => !kept.has(l.threadId));
          deleted += copies.length;
          if (copies.length) gone(accountId, store.forgetSentCopies(copies.map((l) => l.messageRowId)));
          continue;
        }
        const report = await ctx.syncs.get(accountId).actions.deleteForever(group);
        const failed = new Set(report.failedMessageIds);
        if (failed.size) {
          problem = report.errors.some((e) => e.unreachable) ? OFFLINE : "The mail server wouldn't delete some of this mail.";
          log.warn("could not delete for good", { accountId, failed: failed.size, reason: report.errors[0]?.message });
        }
        const done = group.filter((l) => !failed.has(l.messageRowId));
        for (const l of group) if (failed.has(l.messageRowId)) kept.add(l.threadId);
        const folders = new Map<number, number[]>();
        for (const l of done) folders.set(l.folderId, [...(folders.get(l.folderId) ?? []), l.uid]);
        const threads: ThreadId[] = [];
        for (const [folderId, uids] of folders) threads.push(...store.removeUids(folderId, uids));
        deleted += done.length;
        if (threads.length) gone(accountId, threads);
      }
      if (problem) throw new FlintError("network", problem);
      return { deleted };
    },

    async emptyFolder(rawRole, rawAccount) {
      const role = z.enum(["trash", "spam"]).parse(rawRole);
      const only = z.string().optional().parse(rawAccount);
      const accounts = store.listAccounts().filter((a) => a.enabled && !a.sendOnly && (only === undefined || a.id === only));
      const failed: string[] = [];
      const emptied = new Set<AccountId>();
      for (const account of accounts) {
        const folder = store.getFolderByRole(account.id, role);
        if (!folder) continue;
        // Mail that arrives while the server works stays: only what is here now is taken off this computer.
        const uids = store.listLocalUids(folder.id);
        try {
          const out = leaving(folder);
          if (out.length) await ctx.optimistic.replayPending(account.id);
          // A move the server refused is no longer waiting, but its mail is still here.
          if (stillIn(folder, [...out, ...leaving(folder)]).length) throw new Error("mail is still on its way out");
          await ctx.syncs.get(account.id).actions.empty(folder);
          gone(account.id, store.removeUids(folder.id, uids));
          emptied.add(account.id);
        } catch (error) {
          log.warn("could not empty a folder", { accountId: account.id, role, reason: (error as Error).message });
          failed.push(account.email);
        }
      }
      const waiting = moving();
      const inScope = (l: MessageLocation): boolean => {
        const owner = store.getThreadRows(l.threadId)?.accountId;
        if (waiting.has(l.threadId) || (owner !== undefined && !sendOnly(owner) && !emptied.has(owner))) return false;
        return only === undefined || l.accountId === only || owner === only;
      };
      for (const l of sentCopiesIn(role).filter(inScope)) gone(l.accountId, store.forgetSentCopies([l.messageRowId]));
      if (failed.length) throw new FlintError("network", `Couldn't empty ${role === "trash" ? "Trash" : "Spam"} for ${failed.join(", ")}. Try again when you're online.`);
    },
  };
}
