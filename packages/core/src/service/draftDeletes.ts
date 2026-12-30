import { logger } from "../log";
import { isUnreachable } from "../mail/runner";
import type { Store } from "../store";
import type { DraftCopy } from "../store/pendingOps";
import type { AccountId, FlintEvent, ThreadId } from "../types";

const log = logger("service.drafts");
/** Refusals tolerated before a delete is given up and the draft shows again. */
const ATTEMPTS = 3;

export type DraftDeletes = {
  /**
   * Deletes a draft's server copy. The copy leaves the Drafts view at once and stays out: the delete is on disk until the
   * server has done it, so a lost connection, a restart or a sync can't bring the draft back. Never throws.
   */
  discard(accountId: AccountId, copy: DraftCopy): Promise<void>;
  /** Sends the deletes that have not reached the server yet. */
  replay(accountId: AccountId): Promise<void>;
};

export type DraftDeletesDeps = {
  store: Store;
  emit: (event: FlintEvent) => void;
  now: () => number;
  /** Removes the copy from the server. */
  purge: (accountId: AccountId, copy: DraftCopy) => Promise<void>;
};

export function createDraftDeletes(d: DraftDeletesDeps): DraftDeletes {
  const { store } = d;
  const running = new Set<number>();

  /** The local rows of a server copy. */
  function rowsOf(accountId: AccountId, copy: DraftCopy) {
    const folder = copy.path === null ? null : store.getFolderByPath(accountId, copy.path);
    const sameUids = folder && store.getFolderSyncState(folder.id).uidValidity === (copy.uidValidity ?? null);
    const found = [
      ...(copy.messageId ? store.findByMessageId(accountId, copy.messageId) : []),
      ...(sameUids && copy.uid !== null ? [store.findByFolderUid(folder.id, copy.uid)] : []),
    ].filter((m): m is NonNullable<typeof m> => m !== null && (m.draft || m.folderId === folder?.id)); // not every server marks its drafts
    return [...new Map(found.map((m) => [m.id, m])).values()];
  }

  function changed(accountId: AccountId, threadIds: ThreadId[]): void {
    d.emit({ type: "mail_changed", accountId, threadIds: [...new Set(threadIds)] });
  }

  /** Returns false when the server could not be reached, so there is no point in trying the next one. */
  async function send(id: number, accountId: AccountId, copy: DraftCopy): Promise<boolean> {
    if (running.has(id)) return true;
    running.add(id);
    try {
      await d.purge(accountId, copy);
      const threads: ThreadId[] = [];
      for (const m of rowsOf(accountId, copy)) threads.push(...store.removeUids(m.folderId, [m.uid]));
      store.removePendingOp(id);
      changed(accountId, threads);
      return true;
    } catch (error) {
      const reason = (error as Error).message;
      log.warn("could not delete a draft on the server yet", { accountId, reason });
      if (isUnreachable(error)) return false;
      if (store.bumpPendingOp(id, reason) >= ATTEMPTS) {
        store.removePendingOp(id);
        d.emit({ type: "toast", level: "error", message: "The server wouldn't delete a draft, so it's back in Drafts." });
        changed(accountId, rowsOf(accountId, copy).map((m) => m.threadId));
      }
      return true;
    } finally {
      running.delete(id);
    }
  }

  return {
    async discard(accountId, target) {
      if (target.messageId === null && target.uid === null) return;
      const folder = target.path === null ? null : store.getFolderByPath(accountId, target.path);
      const copy = { ...target, uidValidity: folder ? store.getFolderSyncState(folder.id).uidValidity : null };
      const id = store.addDraftDelete(accountId, copy, d.now());
      changed(accountId, rowsOf(accountId, copy).map((m) => m.threadId));
      await send(id, accountId, copy);
    },

    async replay(accountId) {
      for (const p of store.listDraftDeletes(accountId)) if (!(await send(p.id, accountId, p.copy))) return;
    },
  };
}
