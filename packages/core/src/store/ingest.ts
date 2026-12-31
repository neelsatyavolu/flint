import { enqueueConnectorIngest, hasActiveConnectors } from "./connectors";
import { enqueuePorchlightIngest, hasActivePorchlight } from "./porchlight";
import { categorize } from "../categorize";
import { afterCommit, tx } from "../db/open";
import { evaluateRules, resolveCategory, senderMatchesBlocked, type RuleMessage } from "../rules";
import { cleanMessageId } from "../threading";
import { FlintError, type Account, type AccountId, type Address, type Category, type FolderId, type MessageRowId, type Rule, type RuleAction, type ThreadId } from "../types";
import type { AccountsRepo } from "./accounts";
import type { ContactsRepo } from "./contacts";
import type { FolderMeta, FoldersRepo } from "./folders";
import { bodyTextFor, snippetFrom, writeFts } from "./fts";
import { addresses, lowerAddr } from "./mappers";
import type { PendingGuards, PendingOpsRepo } from "./pendingOps";
import type { ReceiptsRepo } from "./receipts";
import { deleteMessages, recomputeThreads, refile } from "./rollup";
import type { RulesRepo } from "./rulesRepo";
import { chunks, Sql } from "./sql";
import { joinSentReplies, resolveThread } from "./threadResolve";
import type { FlagUpdate, IngestAttachment, IngestContext, IngestMessage, IngestOutcome, MessageBody } from "./types";

type Existing = {
  id: number; thread_id: number; folder_id: number; uid: number; category: string | null;
  subject: string; from_json: string; to_json: string; cc_json: string; snippet: string;
};
const EXISTING_COLS = "id, thread_id, folder_id, uid, category, subject, from_json, to_json, cc_json, snippet";

const EXCLUDED_EXPORT_ROLES: Record<string, true> = { spam: true, trash: true, sent: true, drafts: true };

type Run = {
  account: Account; folder: FolderMeta; own: Set<string>; evaluate: boolean; rules: Rule[]; blocked: Set<string>;
  folders: Map<string, { id: number; role: string | null }>; inboxFolderIds: Set<number>;
  bodyTexts: Map<number, string> | null; touched: Set<ThreadId>; now: number; waiting: PendingGuards;
};

export class IngestRepo {
  private ingestListeners = new Set<() => void>();

  /** A wake-up only; callbacks run after the synchronous ingest transaction has committed. */
  onIngest(listener: () => void): () => void {
    this.ingestListeners.add(listener);
    return () => { this.ingestListeners.delete(listener); };
  }

  constructor(
    protected q: Sql,
    private accounts: AccountsRepo,
    private folders: FoldersRepo,
    private contacts: ContactsRepo,
    private rulesRepo: RulesRepo,
    private receipts: ReceiptsRepo,
    private pending: PendingOpsRepo,
  ) {}

  /**
   * Stores a batch of server messages in one transaction: threading, rows, folder membership, attachments,
   * search index, contacts, category, blocked-sender and rule evaluation, then thread rollups.
   */
  ingestMessages(accountId: AccountId, folderId: FolderId, items: IngestMessage[], ctx: IngestContext = {}): IngestOutcome[] {
    return tx(this.q.db, () => {
      const account = this.accounts.requireAccount(accountId);
      const folder = this.folders.requireFolderMeta(folderId);
      if (folder.accountId !== accountId) throw new FlintError("invalid", "That folder belongs to a different account.");
      const evaluate = ctx.evaluate !== false;
      const folders = this.#folderMap(accountId);
      const inboxFolderIds = new Set<number>();
      for (const f of folders.values()) if (f.role === "inbox") inboxFolderIds.add(f.id);
      const connectorsActive = items.length > 0 && hasActiveConnectors(this.q);
      const porchlightActive = items.length > 0 && hasActivePorchlight(this.q);
      const run: Run = {
        account, folder, own: this.accounts.ownAddresses(), evaluate, now: ctx.now ?? Date.now(),
        rules: evaluate ? this.rulesRepo.listRulesFor(accountId) : [],
        blocked: evaluate ? this.rulesRepo.blockedPatterns() : new Set(),
        folders, inboxFolderIds, bodyTexts: connectorsActive ? new Map() : null, touched: new Set(), waiting: this.pending.pendingGuards(),
      };
      const outcomes = items.map((item) => this.#ingestOne(run, item));
      recomputeThreads(this.q, run.touched);
      this.#attachReceiptChanges(run, outcomes);
      if (connectorsActive || porchlightActive) {
        // Destructive rule actions run after body prefetch in the sync engine. Do not export mail while
        // it is waiting to move to an excluded folder; archive actions intentionally remain eligible.
        const excludedThreads = new Set(outcomes.filter((o) => o.blocked || o.ruleActions.some((action) =>
          action.type === "trash" || (action.type === "move" && Object.prototype.hasOwnProperty.call(EXCLUDED_EXPORT_ROLES, run.folders.get(action.folderPath)?.role ?? "")),
        )).map((o) => o.threadId));
        const connBlocked = connectorsActive ? (run.evaluate ? run.blocked : this.rulesRepo.blockedPatterns()) : undefined;
        const connRules = connectorsActive ? (run.evaluate ? run.rules : this.rulesRepo.listRulesFor(accountId)) : undefined;
        const excludedFolderPaths = connectorsActive ? new Set<string>() : undefined;
        if (excludedFolderPaths) {
          for (const [path, f] of run.folders) {
            if (f.role && Object.prototype.hasOwnProperty.call(EXCLUDED_EXPORT_ROLES, f.role)) excludedFolderPaths.add(path);
          }
        }
        for (const outcome of outcomes) {
          if (excludedThreads.has(outcome.threadId)) continue;
          if (connectorsActive) {
            enqueueConnectorIngest(this.q, outcome.messageRowId, run.now, {
              blocked: connBlocked, rules: connRules, excludedFolderPaths,
              bodyText: run.bodyTexts?.get(outcome.messageRowId),
            });
          }
          if (porchlightActive) enqueuePorchlightIngest(this.q, outcome.messageRowId, run.now);
        }
      }
      afterCommit(this.q.db, () => {
        if (this.ingestListeners.size > 0) {
          queueMicrotask(() => { for (const listener of this.ingestListeners) listener(); });
        }
      });
      return outcomes;
    });
  }

  setBody(messageRowId: MessageRowId, body: MessageBody): void {
    tx(this.q.db, () => {
      const row = this.q.get<Existing>(`SELECT ${EXISTING_COLS} FROM messages WHERE id = ?`, messageRowId);
      if (!row) throw new FlintError("not_found", "That message no longer exists.");
      this.#writeBody(row, body.text, body.html);
      if (body.attachments) this.#replaceAttachments(row.id, body.attachments);
    });
  }

  /** Applies server flag changes keyed by (folder, uid). Returns the threads that changed. */
  applyFlags(folderId: FolderId, updates: FlagUpdate[]): ThreadId[] {
    return tx(this.q.db, () => {
      const changed = new Set<ThreadId>();
      const recount = new Set<ThreadId>();
      const waiting = this.pending.pendingGuards();
      for (const u of updates) {
        const r = this.q.get<{ id: number; thread_id: number; seen: number; flagged: number; answered: number; draft: number }>(
          "SELECT id, thread_id, seen, flagged, answered, draft FROM messages WHERE folder_id = ? AND uid = ?", folderId, u.uid,
        );
        if (!r) continue;
        const next = {
          seen: waiting.seen.has(r.id) ? r.seen === 1 : u.seen ?? r.seen === 1,
          flagged: waiting.flagged.has(r.id) ? r.flagged === 1 : u.flagged ?? r.flagged === 1,
          answered: u.answered ?? r.answered === 1, draft: u.draft ?? r.draft === 1,
        };
        if (next.seen === (r.seen === 1) && next.flagged === (r.flagged === 1) && next.answered === (r.answered === 1) && next.draft === (r.draft === 1)) continue;
        this.q.run("UPDATE messages SET seen = ?, flagged = ?, answered = ?, draft = ? WHERE id = ?", next.seen, next.flagged, next.answered, next.draft, r.id);
        changed.add(r.thread_id);
        if (next.flagged !== (r.flagged === 1) || next.draft !== (r.draft === 1)) recount.add(r.thread_id);
      }
      recomputeThreads(this.q, recount);
      return [...changed];
    });
  }

  /** Gmail: replaces label membership (labels are folder paths) for messages located at (folder, uid). Returns changed thread ids. */
  applyGmailLabels(folderId: FolderId, updates: { uid: number; labels: string[] }[]): ThreadId[] {
    return tx(this.q.db, () => {
      const folder = this.folders.requireFolderMeta(folderId);
      const map = this.#folderMap(folder.accountId);
      const waiting = this.pending.pendingGuards();
      const changed = new Set<ThreadId>();
      for (const u of updates) {
        const r = this.q.get<{ id: number; thread_id: number }>("SELECT id, thread_id FROM messages WHERE folder_id = ? AND uid = ?", folderId, u.uid);
        if (!r || waiting.moved.has(r.id)) continue;
        const next = this.#membership(folder.accountId, map, folderId, u.labels);
        const cur = this.q.all<{ folder_id: number }>("SELECT folder_id FROM message_folders WHERE message_id = ?", r.id).map((x) => x.folder_id);
        if (cur.length === next.length && next.every((id) => cur.includes(id))) continue;
        this.#setMembership(r.id, next);
        changed.add(r.thread_id);
      }
      return [...changed];
    });
  }

  /**
   * Server expunged these UIDs from the folder. Deletes the rows located there. Returns affected thread ids.
   * With keepMoving, a message we are moving ourselves stays: its new folder and UID are recorded when the move is over.
   */
  removeUids(folderId: FolderId, uids: number[], opts: { keepMoving?: boolean } = {}): ThreadId[] {
    return tx(this.q.db, () => {
      let ids: number[] = [];
      for (const part of chunks(uids)) {
        ids.push(...this.q.all<{ id: number }>(`SELECT id FROM messages WHERE folder_id = ? AND uid IN (${Sql.marks(part.length)})`, folderId, ...part).map((r) => r.id));
      }
      if (opts.keepMoving && ids.length) {
        const { moved } = this.pending.pendingGuards();
        ids = ids.filter((id) => !moved.has(id));
      }
      return deleteMessages(this.q, ids);
    });
  }

  /** UIDs of messages located in this folder, ascending, optionally from minUid up. */
  listLocalUids(folderId: FolderId, minUid?: number): number[] {
    return this.q.all<{ uid: number }>("SELECT uid FROM messages WHERE folder_id = ? AND uid >= ? ORDER BY uid", folderId, minUid ?? 0).map((r) => r.uid);
  }

  /** Messages listed in this folder, wherever the server keeps them. */
  listFolderMessageIds(folderId: FolderId): MessageRowId[] {
    return this.q.all<{ id: number }>("SELECT message_id AS id FROM message_folders WHERE folder_id = ?", folderId).map((r) => r.id);
  }

  /**
   * The UID to keep a sent copy under: the message's own when the server's copy is already here, else the next one below
   * zero, which no server uses.
   */
  sentCopyUid(folderId: FolderId, messageId: string | null): number {
    const known = messageId === null ? undefined : this.q.get<{ uid: number }>("SELECT uid FROM messages WHERE folder_id = ? AND message_id = ?", folderId, cleanMessageId(messageId));
    return known?.uid ?? Math.min(0, this.q.get<{ uid: number | null }>("SELECT MIN(uid) AS uid FROM messages WHERE folder_id = ?", folderId)?.uid ?? 0) - 1;
  }

  /** Deletes sent copies of a send-only account for good. The server keeps its own, so they are remembered and never read back. */
  forgetSentCopies(ids: MessageRowId[]): ThreadId[] {
    return tx(this.q.db, () => {
      for (const part of chunks(ids)) {
        this.q.run(`INSERT OR IGNORE INTO forgotten_sent (account_id, message_id) SELECT account_id, message_id FROM messages WHERE message_id IS NOT NULL AND id IN (${Sql.marks(part.length)})`, ...part);
      }
      return deleteMessages(this.q, ids);
    });
  }

  /** The messages the user has not deleted here for good. Only a send-only account's server still has those. */
  withoutForgotten(accountId: AccountId, items: IngestMessage[]): IngestMessage[] {
    const gone = new Set(this.q.all<{ id: string }>("SELECT message_id AS id FROM forgotten_sent WHERE account_id = ?", accountId).map((r) => r.id));
    return gone.size === 0 ? items : items.filter((i) => !gone.has(cleanMessageId(i.messageId) ?? ""));
  }

  /** Puts replies sent from a send-only account in the conversations they answer. Returns the threads that changed. */
  joinSentReplies(accountId: AccountId): ThreadId[] {
    return tx(this.q.db, () => {
      const changed = joinSentReplies(this.q, accountId);
      recomputeThreads(this.q, changed);
      return changed;
    });
  }

  // ---- internals

  #folderMap(accountId: AccountId): Map<string, { id: number; role: string | null }> {
    return new Map(this.q.all<{ id: number; path: string; role: string | null }>("SELECT id, path, role FROM folders WHERE account_id = ?", accountId).map((f) => [f.path, { id: f.id, role: f.role }]));
  }

  /**
   * Folder ids a message belongs to: the folder it was seen in plus (Gmail) its label folders, created on demand. Gmail leaves
   * labels such as Drafts and Sent on mail in Trash and Spam but lists it only there, and so does Penfold.
   */
  #membership(accountId: AccountId, map: Map<string, { id: number; role: string | null }>, seenIn: FolderId, labels: string[] | undefined): number[] {
    const set = new Set<number>([seenIn]);
    const role = [...map.values()].find((f) => f.id === seenIn)?.role;
    if (role === "trash" || role === "spam") return [seenIn];
    for (const path of labels ?? []) {
      let f = map.get(path);
      if (!f) {
        const created = this.folders.upsertFolderMeta(accountId, { path });
        f = { id: created.id, role: created.role };
        map.set(path, f);
      }
      set.add(f.id);
    }
    return [...set];
  }

  #setMembership(messageId: number, folderIds: number[]): void {
    this.q.run("DELETE FROM message_folders WHERE message_id = ?", messageId);
    for (const id of folderIds) this.q.run("INSERT OR IGNORE INTO message_folders (message_id, folder_id) VALUES (?,?)", messageId, id);
  }

  #findExisting(run: Run, folderId: FolderId, item: IngestMessage, messageId: string | null): Existing | undefined {
    if (run.account.provider === "gmail" && item.gmMsgid) {
      const r = this.q.get<Existing>(`SELECT ${EXISTING_COLS} FROM messages WHERE account_id = ? AND gm_msgid = ?`, run.account.id, item.gmMsgid);
      if (r) return r;
    }
    const byUid = this.q.get<Existing>(`SELECT ${EXISTING_COLS} FROM messages WHERE folder_id = ? AND uid = ?`, folderId, item.uid);
    if (byUid || !messageId) return byUid;
    // Mail sent from here is stored as it goes out; its server copy is the same message.
    if (run.account.sendOnly) return this.q.get<Existing>(`SELECT ${EXISTING_COLS} FROM messages WHERE account_id = ? AND message_id = ? LIMIT 1`, run.account.id, messageId);
    if (run.account.provider === "gmail") return undefined;
    // Optimistic local move: the row still points at the source folder but is already a member of this one.
    return this.q.get<Existing>(
      `SELECT ${EXISTING_COLS.split(", ").map((c) => `m.${c}`).join(", ")} FROM messages m JOIN message_folders mf ON mf.message_id = m.id
       WHERE m.account_id = ? AND m.message_id = ? AND mf.folder_id = ? AND m.folder_id <> ? LIMIT 1`,
      run.account.id, messageId, folderId, folderId,
    );
  }

  #ingestOne(run: Run, item: IngestMessage): IngestOutcome {
    const messageId = cleanMessageId(item.messageId);
    const msg: IngestMessage = {
      ...item, messageId, inReplyTo: cleanMessageId(item.inReplyTo),
      references: item.references.map(cleanMessageId).filter((v): v is string => v !== null),
    };
    const sender = msg.from[0];
    const fromMe = msg.from.some((a) => run.own.has(lowerAddr(a)));
    const existing = this.#findExisting(run, run.folder.id, msg, messageId);
    return existing ? this.#updateExisting(run, existing, msg, fromMe) : this.#insertNew(run, msg, fromMe, sender);
  }

  #updateExisting(run: Run, row: Existing, msg: IngestMessage, fromMe: boolean): IngestOutcome {
    const gmail = run.account.provider === "gmail";
    const moved = row.folder_id !== run.folder.id || row.uid !== msg.uid;
    if (moved) {
      const clash = this.q.get<{ id: number }>("SELECT id FROM messages WHERE folder_id = ? AND uid = ? AND id <> ?", run.folder.id, msg.uid, row.id);
      if (clash) for (const t of deleteMessages(this.q, [clash.id])) run.touched.add(t);
    }
    const local = this.q.get<{ seen: number; flagged: number }>("SELECT seen, flagged FROM messages WHERE id = ?", row.id)!;
    this.q.run(
      `UPDATE messages SET folder_id = ?, uid = ?, gm_msgid = COALESCE(?, gm_msgid), gm_thrid = COALESCE(?, gm_thrid),
         seen = ?, flagged = ?, answered = ?, draft = ?, has_attachments = ?, size = ? WHERE id = ?`,
      run.folder.id, msg.uid, msg.gmMsgid ?? null, msg.gmThrid ?? null,
      run.waiting.seen.has(row.id) ? local.seen : msg.flags.seen, run.waiting.flagged.has(row.id) ? local.flagged : msg.flags.flagged,
      msg.flags.answered, msg.flags.draft, msg.hasAttachments, msg.size, row.id,
    );
    if (Object.keys(msg.headers).length) this.q.run("UPDATE messages SET headers_json = ? WHERE id = ?", JSON.stringify(msg.headers), row.id);
    if (msg.textBody != null || msg.htmlBody != null) {
      const body = this.#writeBody(row, msg.textBody ?? null, msg.htmlBody ?? null);
      if (run.bodyTexts) run.bodyTexts.set(row.id, body);
    }
    if (msg.attachments && this.q.get<{ n: number }>("SELECT COUNT(*) AS n FROM attachments WHERE message_id = ?", row.id)!.n === 0) this.#replaceAttachments(row.id, msg.attachments);

    const labels = gmail ? msg.gmLabels : undefined;
    if (!moved && run.waiting.moved.has(row.id)) {
      // A move of this message is still on its way to the server, which reports the old place until then.
    } else if (run.account.sendOnly) {
      // Where its mail sits is decided here alone: a copy in Trash stays there when the server's own turns up in Sent.
    } else if (labels || moved) {
      this.#setMembership(row.id, this.#membership(run.account.id, run.folders, run.folder.id, labels));
    } else {
      this.q.run("INSERT OR IGNORE INTO message_folders (message_id, folder_id) VALUES (?,?)", row.id, run.folder.id);
    }
    run.touched.add(row.thread_id);
    return {
      uid: msg.uid, messageRowId: row.id, threadId: row.thread_id, isNew: false,
      category: (row.category as Category | null) ?? "people", fromMe, blocked: false,
      ruleActions: [], mergedThreadIds: [], receiptChanges: [],
    };
  }

  #insertNew(run: Run, msg: IngestMessage, fromMe: boolean, sender: Address | undefined): IngestOutcome {
    const { threadId, mergedThreadIds } = resolveThread(this.q, run.account.id, run.folder.id, msg, run.own);
    refile(this.q, run.account.id, msg.messageId, threadId);
    const isKnown = fromMe || (sender ? this.contacts.hasSentTo(sender.address) : false);
    let category = categorize({ from: sender ?? null, headers: msg.headers, isKnownContact: isKnown, subject: msg.subject });
    const hasBody = msg.textBody != null || msg.htmlBody != null;
    const bodyText = hasBody ? bodyTextFor(msg.textBody, msg.htmlBody) : "";
    const snippet = msg.snippet ?? snippetFrom(bodyText);

    const id = this.q.run(
      `INSERT INTO messages (id, account_id, thread_id, folder_id, uid, gm_msgid, gm_thrid, message_id, in_reply_to, refs, subject,
         from_json, to_json, cc_json, bcc_json, reply_to_json, date, snippet, seen, flagged, answered, draft,
         has_attachments, size, headers_json, body_state, text_body, html_body, category)
       VALUES ((SELECT MAX(id, COALESCE((SELECT MAX(id) FROM messages), 0)) + 1 FROM last_message_id),?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      run.account.id, threadId, run.folder.id, msg.uid, msg.gmMsgid ?? null, msg.gmThrid ?? null, msg.messageId, msg.inReplyTo,
      JSON.stringify(msg.references), msg.subject, JSON.stringify(msg.from), JSON.stringify(msg.to), JSON.stringify(msg.cc),
      JSON.stringify(msg.bcc), JSON.stringify(msg.replyTo), msg.date, snippet, msg.flags.seen, msg.flags.flagged, msg.flags.answered,
      msg.flags.draft, msg.hasAttachments, msg.size, JSON.stringify(msg.headers), hasBody ? "full" : "none",
      msg.textBody ?? null, msg.htmlBody ?? null, category,
    ).lastInsertRowid;

    const labels = run.account.provider === "gmail" ? msg.gmLabels : undefined;
    const memberIds = this.#membership(run.account.id, run.folders, run.folder.id, labels);
    this.#setMembership(id, memberIds);
    if (msg.attachments?.length) this.#replaceAttachments(id, msg.attachments);
    writeFts(this.q, id, { subject: msg.subject, from: msg.from, to: msg.to, cc: msg.cc, body: bodyText });
    if (run.bodyTexts) run.bodyTexts.set(id, bodyText);

    if (!msg.flags.draft) this.#updateContacts(run, msg, fromMe);
    if (fromMe && msg.messageId) this.receipts.linkSentMessage(run.account.id, msg.headers["x-flint-ref"] ?? null, msg.messageId, threadId);

    let blocked = false;
    let actions: RuleAction[] = [];
    if (run.evaluate && !fromMe && !msg.flags.draft) {
      blocked = sender ? senderMatchesBlocked(sender.address, run.blocked) : false;
      const inInbox = memberIds.some((fid) => run.inboxFolderIds.has(fid));
      if (!blocked && inInbox) {
        actions = evaluateRules(run.rules, this.#ruleMessage(run.account.id, msg, bodyText));
        const resolved = resolveCategory(actions, category);
        if (resolved !== category) {
          category = resolved;
          this.q.run("UPDATE messages SET category = ?, category_source = 'rule' WHERE id = ?", category, id);
        }
        if (actions.some((a) => a.type === "mute")) this.q.run("UPDATE threads SET muted = 1 WHERE id = ?", threadId);
      }
    }
    run.touched.add(threadId);
    return { uid: msg.uid, messageRowId: id, threadId, isNew: true, category, fromMe, blocked, ruleActions: actions, mergedThreadIds, receiptChanges: [] };
  }

  #ruleMessage(accountId: string, msg: IngestMessage, body: string): RuleMessage {
    return { accountId, from: msg.from, to: msg.to, cc: msg.cc, bcc: msg.bcc, subject: msg.subject, body, headers: msg.headers, hasAttachments: msg.hasAttachments };
  }

  #updateContacts(run: Run, msg: IngestMessage, fromMe: boolean): void {
    if (fromMe) {
      for (const a of [...msg.to, ...msg.cc, ...msg.bcc]) if (!run.own.has(lowerAddr(a))) this.contacts.touchSent(a, msg.date);
    } else {
      for (const a of msg.from) this.contacts.touchReceived(a, msg.date);
    }
  }

  #writeBody(row: Existing, text: string | null, html: string | null): string {
    const body = bodyTextFor(text, html);
    const snippet = row.snippet || snippetFrom(body);
    this.q.run("UPDATE messages SET text_body = ?, html_body = ?, body_state = 'full', snippet = ? WHERE id = ?", text, html, snippet, row.id);
    writeFts(this.q, row.id, { subject: row.subject, from: addresses(row.from_json), to: addresses(row.to_json), cc: addresses(row.cc_json), body });
    return body;
  }

  #replaceAttachments(messageId: number, list: IngestAttachment[]): void {
    this.q.run("DELETE FROM attachments WHERE message_id = ?", messageId);
    for (const a of list) {
      this.q.run("INSERT INTO attachments (message_id, part, filename, content_type, size, content_id, inline) VALUES (?,?,?,?,?,?,?)",
        messageId, a.part, a.filename, a.contentType, a.size, a.contentId, a.inline);
    }
    this.q.run("UPDATE messages SET has_attachments = ? WHERE id = ?", list.some((a) => !a.inline), messageId);
  }

  #attachReceiptChanges(run: Run, outcomes: IngestOutcome[]): void {
    const seen = new Set<ThreadId>();
    for (let i = outcomes.length - 1; i >= 0; i--) {
      const o = outcomes[i]!;
      if (!o.isNew || o.fromMe || seen.has(o.threadId)) continue;
      seen.add(o.threadId);
      o.receiptChanges = this.receipts.recomputeForThread(o.threadId, run.now);
    }
  }
}
