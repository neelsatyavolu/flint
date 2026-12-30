import { COVERED_BY_LOCAL_DRAFT, NOT_TRASH_OR_SPAM } from "./threadViews";
import type { AccountId, AttachmentInfo, FolderId, MailboxRole, MessageRowId, OutgoingSend, Provider, ThreadId } from "../types";
import { addresses, asCategory } from "./mappers";
import { parseJson, Sql, bool, chunks } from "./sql";
import type { MessageLocation, StoredMessage, StoredThreadMessage, ThreadRows } from "./types";
import { parseUnsubscribe } from "./unsubscribe";
import type { AccountsRepo } from "./accounts";
import { lowerAddr } from "./mappers";
import { NOT_QUEUED_DRAFT } from "./draftList";

type MessageRow = {
  id: number; account_id: string; thread_id: number; folder_id: number; uid: number; gm_msgid: string | null; gm_thrid: string | null;
  message_id: string | null; in_reply_to: string | null; refs: string; subject: string; from_json: string; to_json: string; cc_json: string;
  bcc_json: string; reply_to_json: string; date: number; snippet: string; seen: number; flagged: number; answered: number; draft: number;
  has_attachments: number; size: number; headers_json: string; body_state: string; text_body: string | null; html_body: string | null; category: string | null;
};

export function rowToStored(r: MessageRow): StoredMessage {
  return {
    id: r.id, accountId: r.account_id, threadId: r.thread_id, folderId: r.folder_id, uid: r.uid, gmMsgid: r.gm_msgid, gmThrid: r.gm_thrid,
    messageId: r.message_id, inReplyTo: r.in_reply_to, references: parseJson<string[]>(r.refs, []), subject: r.subject,
    from: addresses(r.from_json), to: addresses(r.to_json), cc: addresses(r.cc_json), bcc: addresses(r.bcc_json), replyTo: addresses(r.reply_to_json),
    date: r.date, snippet: r.snippet, seen: bool(r.seen), flagged: bool(r.flagged), answered: bool(r.answered), draft: bool(r.draft),
    hasAttachments: bool(r.has_attachments), size: r.size, headers: parseJson<Record<string, string>>(r.headers_json, {}),
    bodyLoaded: r.body_state === "full", text: r.text_body, rawHtml: r.html_body, category: asCategory(r.category),
  };
}

/**
 * One message per Message-ID, in thread order. A server can keep several copies of one message (Proton Bridge saves one
 * per SMTP envelope of a tracked send, with only that recipient in To): the copy naming the most recipients wins.
 */
function oneCopyEach(messages: StoredThreadMessage[]): StoredThreadMessage[] {
  const best = new Map<string, StoredThreadMessage>();
  const reach = (m: StoredThreadMessage) => m.to.length + m.cc.length;
  for (const m of messages) {
    if (!m.messageId) continue;
    const prev = best.get(m.messageId);
    if (!prev || reach(m) > reach(prev) || (reach(m) === reach(prev) && m.id > prev.id)) best.set(m.messageId, m);
  }
  const inSent = new Set(messages.filter((m) => m.inSent && m.messageId).map((m) => m.messageId));
  return messages
    .filter((m) => !m.messageId || best.get(m.messageId) === m)
    .map((m) => (m.messageId && inSent.has(m.messageId) && !m.inSent ? { ...m, inSent: true } : m));
}

type AttachmentRow = { id: number; message_id: number; part: string; filename: string; content_type: string; size: number; content_id: string | null; inline: number; cached_path: string | null };

export class MessagesRepo {
  constructor(protected q: Sql, private accounts: AccountsRepo) {}

  getMessage(id: MessageRowId): StoredMessage | null {
    const r = this.q.get<MessageRow>("SELECT * FROM messages WHERE id = ?", id);
    return r ? rowToStored(r) : null;
  }

  /** Every row with this Message-ID header in the account (a message can live in several folders). */
  findByMessageId(accountId: AccountId, messageId: string): StoredMessage[] {
    const id = messageId.trim().replace(/^<+|>+$/g, "");
    return this.q.all<MessageRow>("SELECT * FROM messages WHERE account_id = ? AND message_id = ? ORDER BY id", accountId, id).map(rowToStored);
  }

  findByFolderUid(folderId: FolderId, uid: number): StoredMessage | null {
    const r = this.q.get<MessageRow>("SELECT * FROM messages WHERE folder_id = ? AND uid = ?", folderId, uid);
    return r ? rowToStored(r) : null;
  }

  getAttachment(id: number): (AttachmentInfo & { messageRowId: MessageRowId; part: string; cachedPath: string | null }) | null {
    const r = this.q.get<AttachmentRow>("SELECT * FROM attachments WHERE id = ?", id);
    return r ? { ...this.#toInfo(r), messageRowId: r.message_id, part: r.part, cachedPath: r.cached_path } : null;
  }

  /** Attachment ids of one message with the body part each came from. */
  listAttachments(messageRowId: MessageRowId): { id: number; part: string }[] {
    return this.q.all<{ id: number; part: string }>("SELECT id, part FROM attachments WHERE message_id = ? ORDER BY id", messageRowId);
  }

  /** The attachments of one message, drafts included (getThreadRows leaves drafts of a conversation out). */
  messageAttachments(messageRowId: MessageRowId): AttachmentInfo[] {
    return this.q.all<AttachmentRow>("SELECT * FROM attachments WHERE message_id = ? ORDER BY id", messageRowId).map((a) => this.#toInfo(a));
  }

  setAttachmentCachedPath(id: number, path: string | null): void {
    this.q.run("UPDATE attachments SET cached_path = ? WHERE id = ?", path, id);
  }

  /** Folder/uid locations (with current label membership) of the given messages. */
  getMessageLocations(ids: MessageRowId[]): MessageLocation[] {
    return this.#locations("m.id", ids);
  }

  /** Folder/uid locations of every message in the given threads: what the mail engine needs to run IMAP actions. */
  getThreadLocations(threadIds: ThreadId[]): MessageLocation[] {
    return this.#locations("m.thread_id", threadIds);
  }

  /** Thread plus its messages, oldest first, with attachments and parsed unsubscribe info. HTML is raw: the caller sanitizes. */
  getThreadRows(threadId: ThreadId): ThreadRows | null {
    const t = this.q.get<{ id: number; account_id: string; subject: string; category: string; pinned: number; muted: number; snoozed_until: number | null; resurfaced_at: number | null }>(
      "SELECT * FROM threads WHERE id = ?", threadId,
    );
    if (!t) return null;
    const own = this.accounts.ownAddresses();
    const every = this.q.all<MessageRow>("SELECT * FROM messages WHERE thread_id = ? ORDER BY date, id", threadId);
    // Server drafts (draft=1) are shown through draftIds/the composer, not as conversation messages, unless the thread has nothing else.
    const rows = every.some((r) => r.draft === 0) ? every.filter((r) => r.draft === 0) : every;
    const atts = this.q.all<AttachmentRow>("SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.thread_id = ? ORDER BY a.id", threadId);
    const byMsg = new Map<number, AttachmentInfo[]>();
    for (const a of atts) {
      const info = this.#toInfo(a);
      const list = byMsg.get(a.message_id);
      if (list) list.push(info); else byMsg.set(a.message_id, [info]);
    }
    const sentIds = new Set(this.q.all<{ id: number }>(
      `SELECT m.id FROM messages m JOIN folders f ON f.id = m.folder_id WHERE m.thread_id = ? AND f.role = 'sent'
       UNION SELECT mf.message_id FROM message_folders mf JOIN folders f ON f.id = mf.folder_id JOIN messages m ON m.id = mf.message_id
       WHERE m.thread_id = ? AND f.role = 'sent'`, threadId, threadId,
    ).map((r) => r.id));
    const messages: StoredThreadMessage[] = oneCopyEach(rows.map((r) => {
      const m = rowToStored(r);
      return { ...m, isFromMe: m.from.some((a) => own.has(lowerAddr(a))), inSent: sentIds.has(m.id), attachments: byMsg.get(m.id) ?? [], unsubscribe: parseUnsubscribe(m.headers) };
    }));
    const draftIds = this.q.all<{ id: number }>(`SELECT id FROM drafts WHERE thread_id = ? AND ${NOT_QUEUED_DRAFT} ORDER BY id`, threadId).map((d) => d.id);
    // A conversation that is nothing but drafts shows them as its messages.
    const serverDrafts = rows === every ? [] : this.q.all<{ id: number }>(`SELECT m.id FROM messages m WHERE m.thread_id = ? AND m.draft = 1 AND ${NOT_TRASH_OR_SPAM} AND NOT ${COVERED_BY_LOCAL_DRAFT} ORDER BY m.date, m.id`, threadId)
      .map(({ id }) => rowToStored(every.find((r) => r.id === id)!))
      .map((m) => ({ messageId: m.id, from: m.from[0]?.address ?? "", to: m.to, snippet: m.snippet }));
    const outgoing = this.q.all<{ id: number; draft_id: number; send_at: number; status: OutgoingSend["status"] }>(
      `SELECT s.id, s.draft_id, s.send_at, s.status FROM scheduled_sends s JOIN drafts d ON d.id = s.draft_id
       WHERE d.thread_id = ? AND s.status IN ('pending','awaiting_approval','sending') ORDER BY s.send_at, s.id`, threadId,
    ).map((r) => ({ scheduledId: r.id, draftId: r.draft_id, sendAt: r.send_at, status: r.status }));
    return {
      id: t.id, accountId: t.account_id, subject: t.subject, category: asCategory(t.category) ?? "people",
      pinned: bool(t.pinned), muted: bool(t.muted), snoozedUntil: t.snoozed_until, resurfacedAt: t.resurfaced_at, messages, draftIds, serverDrafts, outgoing,
    };
  }

  #toInfo(a: AttachmentRow): AttachmentInfo {
    return { id: a.id, filename: a.filename, contentType: a.content_type, size: a.size, inline: bool(a.inline), contentId: a.content_id };
  }

  #locations(column: "m.id" | "m.thread_id", ids: number[]): MessageLocation[] {
    const out: MessageLocation[] = [];
    for (const part of chunks(ids)) {
      const marks = Sql.marks(part.length);
      const rows = this.q.all<{
        id: number; thread_id: number; account_id: string; provider: string; folder_id: number; path: string; role: string | null; uid_validity: number | null; uid: number;
        gm_msgid: string | null; message_id: string | null; seen: number; flagged: number; answered: number;
      }>(
        `SELECT m.id, m.thread_id, m.account_id, a.provider, m.folder_id, f.path, f.role, f.uid_validity, m.uid, m.gm_msgid, m.message_id, m.seen, m.flagged, m.answered
         FROM messages m JOIN folders f ON f.id = m.folder_id JOIN accounts a ON a.id = m.account_id
         WHERE ${column} IN (${marks}) ORDER BY m.thread_id, m.date, m.id`, ...part,
      );
      const members = new Map<number, number[]>();
      if (rows.length) {
        for (const mf of this.q.all<{ message_id: number; folder_id: number }>(
          `SELECT message_id, folder_id FROM message_folders WHERE message_id IN (${Sql.marks(rows.length)}) ORDER BY folder_id`, ...rows.map((r) => r.id),
        )) {
          const list = members.get(mf.message_id);
          if (list) list.push(mf.folder_id); else members.set(mf.message_id, [mf.folder_id]);
        }
      }
      for (const r of rows) {
        out.push({
          messageRowId: r.id, threadId: r.thread_id, accountId: r.account_id, provider: r.provider as Provider, folderId: r.folder_id,
          folderPath: r.path, folderRole: (r.role as MailboxRole | null) ?? null, uidValidity: r.uid_validity, uid: r.uid, gmMsgid: r.gm_msgid, messageId: r.message_id,
          seen: bool(r.seen), flagged: bool(r.flagged), answered: bool(r.answered), memberFolderIds: members.get(r.id) ?? [],
        });
      }
    }
    return out;
  }
}
