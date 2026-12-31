import { z } from "zod";
import type { FlintApi } from "../api";
import { logger } from "../log";
import { buildReplyDraft, type ReplyOptions, type ReplySource } from "../mail/compose";
import { findDraftUid, uidExists } from "../mail/send";
import { sanitizeForDisplay } from "../sanitize";
import { FlintError, type Account, type AttachmentInfo, type Draft, type DraftAttachment, type Signature } from "../types";
import { copyIntoDraft, draftDir, removeDraftDir, removeDraftFile, writeIntoDraft } from "./compose-files";
import { defaultSignature, replaceSignature } from "./compose-signature";
import type { ServerDrafts } from "./compose-server-drafts";
import type { ServiceContext } from "./context";
import { trackingBlockedReason } from "./send";

const log = logger("service.drafts");
const INLINE_IMAGE_MAX_BYTES = 2_000_000;
const INLINE_IMAGE_MAX_COUNT = 12;

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const textToHtml = (text: string): string => text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");

export type DraftsApi = Pick<FlintApi,
  "createDraft" | "getDraft" | "updateDraft" | "deleteDraft" | "listDrafts" | "openServerDraft" | "deleteServerDraft" | "addAttachment" | "removeAttachment">;

const address = z.object({
  name: z.string().max(300),
  address: z.string().trim().min(3).max(320).refine((a) => a.includes("@") && !/\s/.test(a), "Enter a full email address."),
});
const initSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("new"), accountId: z.string().optional(), to: z.array(address).max(500).optional(),
    cc: z.array(address).max(500).optional(), bcc: z.array(address).max(500).optional(),
    subject: z.string().max(998).optional(), html: z.string().max(5_000_000).optional(), templateId: z.number().int().positive().optional(),
  }),
  z.object({ mode: z.enum(["reply", "replyAll", "forward"]), messageId: z.number().int().positive(), html: z.string().max(5_000_000).optional() }),
]);
const patchSchema = z.object({
  from: z.string().trim().min(3).max(320), accountId: z.string(), to: z.array(address).max(500), cc: z.array(address).max(500),
  bcc: z.array(address).max(500), subject: z.string().max(998), html: z.string().max(5_000_000),
  signatureId: z.number().int().positive().nullable(), track: z.boolean(), remindAt: z.number().int().positive().nullable(),
}).partial().strict();

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new FlintError("invalid", result.error.issues[0]?.message ?? "That input is not valid.");
  return result.data;
}

const addressesOf = (a: Account): string[] => [a.email, ...a.aliases].map((x) => x.toLowerCase());

/** The send-as address of the account that the original was sent to, so a reply goes out from the same alias. */
function replyFrom(account: Account, msg: { to: { address: string }[]; cc: { address: string }[] }): string {
  const addressed = new Set([...msg.to, ...msg.cc].map((a) => a.address.toLowerCase()));
  const alias = account.aliases.find((a) => addressed.has(a.toLowerCase()));
  return addressed.has(account.email.toLowerCase()) || !alias ? account.email : alias;
}

function draftsInner(ctx: ServiceContext, serverDrafts: ServerDrafts): DraftsApi {
  const { store } = ctx;

  const creator = (): string => { const agent = ctx.caller(); return agent ? `agent:${agent}` : "user"; };
  const changed = (d: Pick<Draft, "accountId" | "threadId">): void =>
    ctx.emit({ type: "mail_changed", accountId: d.accountId, threadIds: d.threadId === null ? [] : [d.threadId] });
  /**
   * An agent may not touch a draft that is queued to send: the person approved (or is about to approve) the mail
   * as it was when it was queued. They must cancel the send first. Agents also only delete drafts they made.
   */
  function assertAgentMayChange(draft: Draft, deleting = false): void {
    const agent = ctx.caller();
    if (!agent) return;
    if (deleting && draft.createdBy !== `agent:${agent}`) {
      throw new FlintError("permission", "Agents can only delete drafts they created.");
    }
    if (store.findOpenScheduledForDraft(draft.id)) {
      throw new FlintError("conflict", "This draft is queued to send. Cancel the send before changing it.");
    }
  }
  const trackDefault = (): boolean => { const r = ctx.getSettings().receipts; return r.enabled && r.defaultOn; };

  function firstAccount(): Account {
    const accounts = store.listAccounts();
    const account = accounts.find((a) => a.enabled && !a.sendOnly) ?? accounts.find((a) => a.enabled) ?? accounts[0];
    if (!account) throw new FlintError("invalid", "Add an account before writing mail.");
    return account;
  }

  /** Mail forwarded here from an address set up for sending is answered from that address. */
  function senderFor(account: Account, msg: { to: { address: string }[]; cc: { address: string }[] }): Account {
    const addressed = new Set([...msg.to, ...msg.cc].map((a) => a.address.toLowerCase()));
    const sentTo = (a: Account): boolean => addressesOf(a).some((x) => addressed.has(x));
    if (sentTo(account)) return account;
    return store.listAccounts().find((a) => a.sendOnly && a.enabled && sentTo(a)) ?? account;
  }

  function body(base: string, sig: Signature | null): string {
    return sig ? replaceSignature(base, sig) : base;
  }

  async function createNew(init: Extract<z.infer<typeof initSchema>, { mode: "new" }>): Promise<Draft> {
    const account = init.accountId ? store.getAccount(init.accountId) : firstAccount();
    if (!account) throw new FlintError("not_found", "That account no longer exists.");
    const template = init.templateId === undefined ? null : store.getTemplate(init.templateId);
    if (init.templateId !== undefined && !template) throw new FlintError("not_found", "That template no longer exists.");
    const sig = defaultSignature(store, ctx.getSettings(), account.id, "new");
    return store.createDraft({
      accountId: account.id, from: account.email, mode: "new", to: init.to ?? [], cc: init.cc ?? [], bcc: init.bcc ?? [],
      subject: init.subject ?? template?.subject ?? "",
      html: body(`${template?.html ?? ""}${init.html ?? ""}`, sig), signatureId: sig?.id ?? null,
      track: trackDefault(), createdBy: creator(),
    }, ctx.now());
  }

  /** Copies a message's attachments into the draft's folder. Every one or an error: a draft that lost some would be saved and sent without them. */
  async function carryAttachments(draft: Draft, accountId: string, attachments: AttachmentInfo[]): Promise<DraftAttachment[]> {
    const out: DraftAttachment[] = [];
    for (const a of attachments) {
      const data = await ctx.syncs.get(accountId).fetchAttachment(a.id);
      out.push(await writeIntoDraft(draftDir(ctx.platform.dataDir, draft.id), a.filename, a.contentType, data, out));
    }
    return out;
  }

  /** Fills the new draft with the attachments, or takes the draft away again when one can't be loaded. */
  async function withAttachments(draft: Draft, accountId: string, attachments: AttachmentInfo[], failure: string): Promise<Draft> {
    try {
      const carried = await carryAttachments(draft, accountId, attachments);
      return carried.length ? store.updateDraft(draft.id, { attachments: carried }, ctx.now()) : draft;
    } catch (error) {
      store.deleteDraft(draft.id);
      await removeDraftDir(draftDir(ctx.platform.dataDir, draft.id));
      log.warn("could not carry attachments into a draft", { reason: (error as Error).message });
      throw error instanceof FlintError ? error : new FlintError("network", failure);
    }
  }

  /** Inline (cid:) images of the original, so a reply or forward keeps the pictures in its quoted body. Best effort. */
  async function inlineImagesFor(accountId: string, messageRowId: number, html: string | null): Promise<NonNullable<ReplyOptions["inlineImages"]>> {
    const out: NonNullable<ReplyOptions["inlineImages"]> = {};
    if (!html || !/cid:/i.test(html)) return out;
    const inline = store.messageAttachments(messageRowId)
      .filter((a) => a.inline && a.contentId && /^image\//i.test(a.contentType) && a.size <= INLINE_IMAGE_MAX_BYTES)
      .slice(0, INLINE_IMAGE_MAX_COUNT);
    await Promise.all(inline.map(async (a) => {
      try {
        const data = await ctx.syncs.get(accountId).fetchAttachment(a.id);
        const cid = a.contentId!.replace(/^<|>$/g, "");
        out[cid] = out[cid.toLowerCase()] = { contentType: a.contentType, data };
      } catch (error) {
        log.warn("could not load an inline image for the quote", { reason: (error as Error).message });
      }
    }));
    return out;
  }

  async function createFromMessage(init: Extract<z.infer<typeof initSchema>, { mode: "reply" | "replyAll" | "forward" }>): Promise<Draft> {
    if (!store.getMessage(init.messageId)) throw new FlintError("not_found", "That message no longer exists.");
    await ctx.ensureBodies([init.messageId]);
    const msg = store.getMessage(init.messageId)!;
    if (init.mode === "forward" && !msg.bodyLoaded) throw new FlintError("network", "Couldn't load the message to forward. Check your connection and try again.");
    const account = store.requireAccount(msg.accountId);
    const source: ReplySource = {
      from: msg.from, to: msg.to, cc: msg.cc, replyTo: msg.replyTo, subject: msg.subject, date: msg.date,
      messageId: msg.messageId, references: msg.references, rawHtml: msg.rawHtml, text: msg.text,
    };
    const sender = senderFor(account, msg);
    const inlineImages = await inlineImagesFor(account.id, msg.id, msg.rawHtml);
    const reply = buildReplyDraft(source, init.mode, store.ownAddresses(), { inlineImages });
    const sig = defaultSignature(store, ctx.getSettings(), sender.id, init.mode);
    const draft = store.createDraft({
      accountId: sender.id, from: replyFrom(sender, msg), mode: init.mode, sourceMessageId: msg.id, threadId: msg.threadId,
      to: reply.to, cc: reply.cc, subject: reply.subject, html: body(init.html ?? "", sig), quotedHtml: reply.quotedHtml,
      signatureId: sig?.id ?? null, track: trackDefault(), createdBy: creator(),
      inReplyTo: reply.inReplyTo, references: reply.references,
    }, ctx.now());
    if (init.mode !== "forward") return draft;
    return withAttachments(draft, account.id, store.messageAttachments(msg.id).filter((a) => !a.inline), "Couldn't load the attachments to forward. Try again.");
  }

  /**
   * UID of the draft's copy in the Drafts folder. A message synced from Gmail's All Mail has to be looked up there by Message-ID.
   * Null when the server can't be asked. Throws when the server no longer has the draft, after taking its row out of the list.
   */
  async function serverUidOf(msg: { accountId: string; folderId: number; uid: number; messageId: string | null; threadId: number }): Promise<number | null> {
    const folder = store.getFolderByRole(msg.accountId, "drafts");
    if (folder && folder.id === msg.folderId) return msg.uid;
    if (!folder || !msg.messageId) return null;
    const sync = ctx.syncs.get(msg.accountId);
    const home = store.requireFolder(msg.folderId).path;
    let still: boolean;
    let uid: number | null;
    try {
      uid = await findDraftUid(sync, folder.path, msg.messageId);
      still = await uidExists(sync, home, msg.uid);
      if (uid !== null && still) return uid;
    } catch (error) {
      log.warn("could not find the server copy of a draft", { reason: (error as Error).message });
      return null;
    }
    if (!still) {
      store.removeUids(msg.folderId, [msg.uid]);
      ctx.emit({ type: "mail_changed", accountId: msg.accountId, threadIds: [msg.threadId] });
    }
    if (uid === null) throw new FlintError("not_found", "That draft was already sent or deleted.");
    // Edited in another app since the last sync: the text here is the old one, and saving it would replace the new one.
    void sync.syncFolderNow(msg.folderId).catch((e: Error) => log.warn("sync after a changed draft failed", { reason: e.message }));
    throw new FlintError("not_found", "That draft was just changed in another app. Open it again in a moment.");
  }

  /** A second open waits for the first, or it would make another draft or show one whose files are still loading. */
  const opening = new Map<number, Promise<Draft>>();
  function openServerDraft(rawId: number): Promise<Draft> {
    const running = opening.get(rawId);
    if (running) return running;
    const work = adoptServerDraft(rawId).finally(() => opening.delete(rawId));
    opening.set(rawId, work);
    return work;
  }

  async function adoptServerDraft(rawId: number): Promise<Draft> {
    const id = parse(z.number().int().positive(), rawId);
    const first = store.getMessage(id);
    if (!first) throw new FlintError("not_found", "That draft is no longer on this computer.");
    const linked = store.findDraftByServerCopy(first.accountId, first.messageId, first.folderId, first.uid);
    if (linked) return linked;
    if (!first.draft && store.getFolderByRole(first.accountId, "drafts")?.id !== first.folderId) {
      throw new FlintError("invalid", "That message isn't a draft.");
    }
    const serverUid = await serverUidOf(first);
    await ctx.ensureBodies([id]);
    const msg = store.getMessage(id) ?? first;
    // An empty draft here would be saved over the real one at the next edit.
    if (!msg.bodyLoaded) throw new FlintError("network", "Couldn't load that draft. Check your connection and try again.");
    const account = store.requireAccount(msg.accountId);
    const mine = addressesOf(account);
    const sender = msg.from.find((a) => mine.includes(a.address.toLowerCase()))?.address ?? account.email;
    const source = msg.inReplyTo ? store.findByMessageId(account.id, msg.inReplyTo).find((m) => !m.draft) : undefined;
    // Not every app says what a reply answers. One that is grouped with a conversation stays in it.
    const threadId = source?.threadId ?? (store.getThreadRows(msg.threadId)?.messages.some((m) => !m.draft) ? msg.threadId : null);
    const rawHtml = msg.rawHtml ?? (msg.text ? textToHtml(msg.text) : "");
    const images = await inlineImagesFor(account.id, msg.id, msg.rawHtml);
    const shown = new Set<string>();
    const cidResolver = (cid: string): string | null => {
      const image = images[cid] ?? images[cid.toLowerCase()];
      if (!image) return null;
      shown.add(cid.toLowerCase());
      return `data:${image.contentType};base64,${Buffer.from(image.data).toString("base64")}`;
    };
    const html = rawHtml ? sanitizeForDisplay(rawHtml, { allowRemoteImages: true, blockTrackers: false, cidResolver }).html : "";
    const draft = store.createDraft({
      accountId: account.id, from: sender, mode: source ? "reply" : "new", sourceMessageId: source?.id ?? null, threadId,
      to: msg.to, cc: msg.cc, bcc: msg.bcc, subject: msg.subject, html, track: trackDefault(), createdBy: creator(),
      inReplyTo: msg.inReplyTo, references: msg.references,
    }, ctx.now());
    store.setDraftMeta(draft.id, { serverUid, serverMessageId: msg.messageId });
    // A picture that could not go back into the text is kept as a file.
    const files = store.messageAttachments(msg.id).filter((a) => !a.inline || !a.contentId || !shown.has(a.contentId.replace(/^<|>$/g, "").toLowerCase()));
    const result = await withAttachments(draft, account.id, files, "Couldn't load that draft's attachments. Check your connection and try again.");
    changed(result);
    ctx.emit({ type: "mail_changed", accountId: account.id, threadIds: [msg.threadId] });
    return result;
  }

  async function deleteDraft(id: number): Promise<void> {
    const draft = store.getDraft(parse(z.number().int().positive(), id));
    if (!draft) return;
    assertAgentMayChange(draft, true);
    if (store.findOpenScheduledForDraft(draft.id)?.status === "sending") {
      throw new FlintError("conflict", "This message is being sent right now.");
    }
    await serverDrafts.remove(draft.id);
    await removeDraftDir(draftDir(ctx.platform.dataDir, draft.id));
    ctx.scheduler.poke();
    changed(draft);
  }

  /** The account a patch moves the draft to, and the address it sends from. */
  function resolveSender(draft: Draft, patch: z.infer<typeof patchSchema>): { account: Account; from: string } {
    const wanted = patch.from?.toLowerCase();
    const owner = wanted ? store.listAccounts().find((a) => addressesOf(a).includes(wanted)) : undefined;
    if (patch.from && !owner) throw new FlintError("invalid", "That address doesn't belong to any of your accounts.");
    const account = patch.accountId ? store.getAccount(patch.accountId) : (owner ?? store.requireAccount(draft.accountId));
    if (!account) throw new FlintError("not_found", "That account no longer exists.");
    if (patch.accountId && owner && owner.id !== account.id) throw new FlintError("invalid", "That address belongs to a different account.");
    const from = patch.from ?? (account.id === draft.accountId ? draft.from : account.email);
    if (!addressesOf(account).includes(from.toLowerCase())) throw new FlintError("invalid", "That address doesn't belong to this account.");
    return { account, from };
  }

  return {
    async createDraft(rawInit) {
      const init = parse(initSchema, rawInit);
      const draft = init.mode === "new" ? await createNew(init) : await createFromMessage(init);
      changed(draft);
      return draft;
    },

    async getDraft(id) {
      return store.requireDraft(parse(z.number().int().positive(), id));
    },

    async listDrafts() {
      return store.listDrafts();
    },

    openServerDraft,

    async deleteServerDraft(rawId) {
      if (ctx.caller()) throw new FlintError("permission", "Agents can't delete drafts they didn't write.");
      const msg = store.getMessage(parse(z.number().int().positive(), rawId));
      if (!msg) return;
      const linked = store.findDraftByServerCopy(msg.accountId, msg.messageId, msg.folderId, msg.uid);
      if (linked) return deleteDraft(linked.id);
      if (!msg.draft && store.getFolderByRole(msg.accountId, "drafts")?.id !== msg.folderId) throw new FlintError("invalid", "That message isn't a draft.");
      await ctx.draftDeletes.discard(msg.accountId, { messageId: msg.messageId, path: store.requireFolder(msg.folderId).path, uid: msg.uid });
    },

    async updateDraft(id, rawPatch) {
      const patch = parse(patchSchema, rawPatch);
      const draft = store.requireDraft(parse(z.number().int().positive(), id));
      assertAgentMayChange(draft);
      const sender = resolveSender(draft, patch);
      const accountChanged = sender.account.id !== draft.accountId;

      let signatureId = draft.signatureId;
      let html = patch.html ?? draft.html;
      if (patch.signatureId !== undefined || accountChanged) {
        const sig = patch.signatureId === undefined
          ? defaultSignature(store, ctx.getSettings(), sender.account.id, draft.mode)
          : patch.signatureId === null ? null : store.getSignature(patch.signatureId);
        if (patch.signatureId && !sig) throw new FlintError("not_found", "That signature no longer exists.");
        html = replaceSignature(html, sig);
        signatureId = sig?.id ?? null;
      }
      const { from: _from, accountId: _account, signatureId: _sig, html: _html, ...rest } = patch;
      if (accountChanged) serverDrafts.detach(draft.id);
      const updated = store.updateDraft(draft.id, {
        ...rest, accountId: sender.account.id, from: sender.from, html, signatureId,
      }, ctx.now());
      serverDrafts.touch(draft.id);
      return updated;
    },

    deleteDraft,

    async addAttachment(draftId, filePath) {
      if (ctx.caller()) throw new FlintError("permission", "Agents can't attach files from this computer.");
      const draft = store.requireDraft(parse(z.number().int().positive(), draftId));
      const path = parse(z.string().min(1).max(4096), filePath);
      const att = await copyIntoDraft(draftDir(ctx.platform.dataDir, draft.id), path, draft.attachments);
      const updated = store.updateDraft(draft.id, { attachments: [...draft.attachments, att] }, ctx.now());
      serverDrafts.touch(draft.id);
      return updated;
    },

    async removeAttachment(draftId, attachmentId) {
      const draft = store.requireDraft(parse(z.number().int().positive(), draftId));
      assertAgentMayChange(draft);
      const target = draft.attachments.find((a) => a.id === attachmentId);
      if (!target) return draft;
      const updated = store.updateDraft(draft.id, { attachments: draft.attachments.filter((a) => a.id !== attachmentId) }, ctx.now());
      await removeDraftFile(draftDir(ctx.platform.dataDir, draft.id), target.path);
      serverDrafts.touch(draft.id);
      return updated;
    },
  };
}

/** The drafts methods, with each returned draft carrying why read receipts can't be used right now (see Draft.trackingBlockedReason). */
export function draftsApi(ctx: ServiceContext, serverDrafts: ServerDrafts): DraftsApi {
  const inner = draftsInner(ctx, serverDrafts);
  const mark = (d: Draft): Draft => ({ ...d, trackingBlockedReason: trackingBlockedReason(ctx) });
  return {
    ...inner,
    createDraft: async (init) => mark(await inner.createDraft(init)),
    getDraft: async (id) => mark(await inner.getDraft(id)),
    updateDraft: async (id, patch) => mark(await inner.updateDraft(id, patch)),
    listDrafts: async () => (await inner.listDrafts()).map(mark),
    openServerDraft: async (id) => mark(await inner.openServerDraft(id)),
    addAttachment: async (id, path) => mark(await inner.addAttachment(id, path)),
    removeAttachment: async (id, attachmentId) => mark(await inner.removeAttachment(id, attachmentId)),
  };
}
