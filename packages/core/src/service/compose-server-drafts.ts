import { buildMime, newMessageId } from "../mail/compose";
import { deleteDraftByUid, findDraftUid, replaceDraft } from "../mail/send";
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
  /** Waits for a running upload, cancels a pending one and removes the server copy. Call before deleting the local row. */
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
  function dropReplacedCopy(accountId: string, folderId: number, previous: DraftMeta, newUid: number | null): void {
    const stale = [
      ...(previous.serverMessageId ? store.findByMessageId(accountId, previous.serverMessageId) : []),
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
      const uid = await replaceDraft(ctx.syncs.get(account.id), folder.path, meta.serverUid, mime);
      if (store.getDraft(draftId)?.accountId === account.id) {
        store.setDraftMeta(draftId, { serverUid: uid, serverMessageId: messageId });
        dropReplacedCopy(account.id, folder.id, meta, uid);
      }
      else if (uid !== null) await deleteDraftByUid(ctx.syncs.get(account.id), folder.path, uid);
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
      dropReplacedCopy(draft.accountId, folder.id, meta, null);
      // A running upload replaces this copy itself, so let it finish first.
      void (running.get(draftId) ?? Promise.resolve())
        .then(async () => {
          const runner = ctx.syncs.get(draft.accountId);
          // Some servers don't say which UID an upload got; the Message-ID still finds it.
          const uid = serverUid ?? (serverMessageId ? await findDraftUid(runner, folder.path, serverMessageId) : null);
          if (uid !== null) await deleteDraftByUid(runner, folder.path, uid);
        })
        .catch((error: Error) => log.warn("could not remove a draft from its old account", { draftId, reason: error.message }));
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
      await (running.get(draftId) ?? Promise.resolve());
      const draft = store.getDraft(draftId);
      if (!draft) return;
      const serverUid = store.getDraftMeta(draftId).serverUid;
      if (serverUid === null) return;
      try {
        const folder = store.getFolderByRole(draft.accountId, "drafts");
        if (folder) await deleteDraftByUid(ctx.syncs.get(draft.accountId), folder.path, serverUid);
      } catch (error) {
        log.warn("could not remove a draft from the server", { draftId, reason: (error as Error).message });
      }
    },

    stop() {
      stopped = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
