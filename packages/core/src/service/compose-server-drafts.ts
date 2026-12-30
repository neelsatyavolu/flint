import { buildMime, newMessageId } from "../mail/compose";
import { findDraftUid, replaceDraft } from "../mail/send";
import { logger } from "../log";
import type { DraftMeta } from "../store";
import type { ServiceContext } from "./context";
import { draftMimeInput } from "./compose-mime";

const log = logger("service.drafts");

/** SPEC section 3: the server Drafts copy is replaced at most every 10 seconds while a draft is being edited. */
export const SERVER_DRAFT_DELAY_MS = 10_000;

export type ServerDrafts = {
  /** Marks the draft as edited; its server copy is refreshed once the delay passes. */
  touch(draftId: number): void;
  /** Cancels a pending upload and removes the server copy. Deletes the local row too, before anything that can be slow or fail. */
  remove(draftId: number): Promise<void>;
  /** The draft is moving to another account: forgets its server copy there and removes it. Call before saving the new account. */
  detach(draftId: number): void;
  /** Uploads now (tests, shutdown). */
  flush(draftId: number): Promise<void>;
  /** Cancels pending debounce timers on shutdown. */
  stop(): void;
};

export function createServerDrafts(ctx: ServiceContext, delayMs: number = SERVER_DRAFT_DELAY_MS): ServerDrafts {
  const { store } = ctx;
  const timers = new Map<number, NodeJS.Timeout>();
  const running = new Map<number, Promise<void>>();
  let stopped = false;

  const isBlank = (d: { to: unknown[]; cc: unknown[]; bcc: unknown[]; subject: string; html: string; attachments: unknown[] }): boolean =>
    d.to.length + d.cc.length + d.bcc.length + d.attachments.length === 0 && !d.subject.trim() && !d.html.replace(/<[^>]*>/g, "").trim();

  /** The replaced copy is gone from the server; drop the local mirror of it now so the Drafts view never lists both until the next sync. */
  function dropReplacedCopy(accountId: string, folderId: number, previous: DraftMeta, newUid: number | null, every = false): void {
    const stale = [
      // An autosave leaves the copies other apps made of the draft (see replaceDraft), so they stay here too.
      ...(every && previous.serverMessageId ? store.findByMessageId(accountId, previous.serverMessageId) : []),
      ...(previous.serverUid !== null ? [store.findByFolderUid(folderId, previous.serverUid)] : []),
    ].filter((m): m is NonNullable<typeof m> => m !== null && m.draft && !(m.folderId === folderId && m.uid === newUid));
    const threads = new Set<number>();
    for (const folder of new Set(stale.map((m) => m.folderId))) {
      for (const id of store.removeUids(folder, stale.filter((m) => m.folderId === folder).map((m) => m.uid))) threads.add(id);
    }
    if (threads.size) ctx.emit({ type: "mail_changed", accountId, threadIds: [...threads] });
  }

  async function upload(draftId: number): Promise<void> {
    const draft = store.getDraft(draftId);
    if (!draft || isBlank(draft)) return;
    const account = store.getAccount(draft.accountId);
    if (!account || account.sendOnly) return;
    try {
      const folder = store.ensureFolderByRole(account.id, "drafts");
      const meta = store.getDraftMeta(draftId);
      const input = draftMimeInput(store, draft, account, false);
      const messageId = newMessageId(draft.from);
      const mime = await buildMime({ ...input, messageId, keepBcc: true, date: new Date(ctx.now()) });
      const gmailTrash = account.provider === "gmail" ? (store.getFolderByRole(account.id, "trash")?.path ?? null) : null;
      const saved = await replaceDraft(ctx.syncs.get(account.id), folder.path,
        meta.serverUid === null && meta.serverMessageId === null ? null
          : { messageId: meta.serverMessageId, path: folder.path, uid: meta.serverUid, uidValidity: store.getFolderSyncState(folder.id).uidValidity }, mime, gmailTrash,
        // Exactly that copy: another app's newer version of the draft has the same Message-ID.
        (old) => void ctx.draftDeletes.discard(account.id, { ...old, messageId: null }));
      // Some servers don't say where they put it.
      const uid = saved ?? await findDraftUid(ctx.syncs.get(account.id), folder.path, messageId).catch(() => null);
      if (store.getDraft(draftId)?.accountId === account.id) {
        store.setDraftMeta(draftId, { serverUid: uid, serverMessageId: messageId });
        dropReplacedCopy(account.id, folder.id, meta, uid);
      }
      // Deleted or moved to another account while it was uploading.
      else await ctx.draftDeletes.discard(account.id, { messageId, path: folder.path, uid });
    } catch (error) {
      log.warn("could not save a draft to the server", { draftId, reason: (error as Error).message });
    }
  }

  function start(draftId: number): Promise<void> {
    const job = upload(draftId).finally(() => { running.delete(draftId); });
    running.set(draftId, job);
    return job;
  }

  return {
    touch(draftId) {
      if (stopped || timers.has(draftId)) return;
      const timer = setTimeout(() => {
        timers.delete(draftId);
        if (stopped) return;
        const previous = running.get(draftId) ?? Promise.resolve();
        void previous.then(() => { if (!stopped) return start(draftId); });
      }, delayMs);
      timer.unref();
      timers.set(draftId, timer);
    },

    detach(draftId) {
      const draft = store.getDraft(draftId);
      const meta = store.getDraftMeta(draftId);
      const { serverUid, serverMessageId } = meta;
      if (!draft || (serverUid === null && serverMessageId === null)) return;
      store.setDraftMeta(draftId, { serverUid: null, serverMessageId: null });
      const folder = store.getFolderByRole(draft.accountId, "drafts");
      if (!folder) return;
      dropReplacedCopy(draft.accountId, folder.id, meta, null, true);
      void ctx.draftDeletes.discard(draft.accountId, { messageId: serverMessageId, path: folder.path, uid: serverUid });
    },

    async flush(draftId) {
      const timer = timers.get(draftId);
      if (timer) { clearTimeout(timer); timers.delete(draftId); }
      await (running.get(draftId) ?? Promise.resolve());
      await start(draftId);
    },

    async remove(draftId) {
      const timer = timers.get(draftId);
      if (timer) { clearTimeout(timer); timers.delete(draftId); }
      const draft = store.getDraft(draftId);
      if (!draft) return;
      const { serverUid, serverMessageId } = store.getDraftMeta(draftId);
      const folder = store.getFolderByRole(draft.accountId, "drafts");
      store.deleteDraft(draftId);
      // An upload still running finds the draft gone and removes the copy it made.
      await ctx.draftDeletes.discard(draft.accountId, { messageId: serverMessageId, path: folder?.path ?? null, uid: folder ? serverUid : null });
    },

    stop() {
      stopped = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
