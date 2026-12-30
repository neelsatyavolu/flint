import type { AccountId, FolderId, MessageRowId, ThreadId } from "../types";
import { recomputeThreads } from "./rollup";
import { parseJson, type Sql } from "./sql";

export type PendingKind = "seen" | "flagged" | "archive" | "trash" | "spam" | "unspam" | "move_inbox" | "move_folder";
/** Kinds that change which folders a message is in. */
const MOVES = new Set<string>(["archive", "trash", "spam", "unspam", "move_inbox", "move_folder"]);

/** Where the server copy of a deleted draft can be found: by Message-ID in the Drafts folder, or at a folder and UID (as long as the folder has the same UIDVALIDITY). */
export type DraftCopy = { messageId: string | null; path: string | null; uid: number | null; uidValidity?: number | null };
export type PendingDraftDelete = { id: number; accountId: AccountId; copy: DraftCopy; createdAt: number };

/** What waiting operations have already changed locally, so a sync that still sees the old state leaves it alone. */
export type PendingGuards = { moved: ReadonlySet<MessageRowId>; seen: ReadonlySet<MessageRowId>; flagged: ReadonlySet<MessageRowId> };

/** What a server operation is, in a form that survives a restart. `arg` is the boolean or folder id the operation needs. */
export type PendingOpSpec = { kind: PendingKind; arg?: boolean | number };

export type PendingOp = {
  id: number; accountId: AccountId; kind: PendingKind; arg: boolean | number | null;
  messageIds: MessageRowId[]; createdAt: number; attempts: number;
};

type Row = { id: number; account_id: string; kind: string; arg: string | null; message_ids: string; created_at: number; attempts: number };

const isMove = (p: PendingOp): boolean => MOVES.has(p.kind);

const toOp = (r: Row): PendingOp => ({
  id: r.id, accountId: r.account_id, kind: r.kind as PendingKind, arg: parseJson<boolean | number | null>(r.arg, null),
  messageIds: parseJson<number[]>(r.message_ids, []), createdAt: r.created_at, attempts: r.attempts,
});

export class PendingOpsRepo {
  constructor(protected q: Sql) {}

  addPendingOp(accountId: AccountId, op: PendingOpSpec, messageIds: MessageRowId[], now: number = Date.now()): number {
    return this.q.run(
      "INSERT INTO pending_ops (account_id, kind, arg, message_ids, created_at) VALUES (?,?,?,?,?)",
      accountId, op.kind, op.arg === undefined ? null : JSON.stringify(op.arg), JSON.stringify(messageIds), now,
    ).lastInsertRowid;
  }

  removePendingOp(id: number): void {
    this.q.run("DELETE FROM pending_ops WHERE id = ?", id);
  }

  /** Records a failed replay and returns the attempts so far. */
  bumpPendingOp(id: number, error: string): number {
    this.q.run("UPDATE pending_ops SET attempts = attempts + 1, last_error = ? WHERE id = ?", error.slice(0, 300), id);
    return this.q.get<{ attempts: number }>("SELECT attempts FROM pending_ops WHERE id = ?", id)?.attempts ?? 0;
  }

  /** Leaves only these messages in an operation, the rest having reached the server. Messages it no longer holds stay out. */
  narrowPendingOp(id: number, messageIds: MessageRowId[]): void {
    this.q.run(`UPDATE pending_ops SET message_ids = (SELECT json_group_array(value) FROM json_each(message_ids) WHERE value IN (SELECT value FROM json_each(?)))
      WHERE id = ?`, JSON.stringify(messageIds), id);
  }

  getPendingOp(id: number): PendingOp | null {
    const r = this.q.get<Row>("SELECT * FROM pending_ops WHERE id = ? AND kind <> 'delete_draft'", id);
    return r ? toOp(r) : null;
  }

  /**
   * The newest operation decides: earlier moves of its messages (or earlier values of the same flag) that are still waiting
   * are forgotten. On Gmail an earlier label stays, as filing under a label and then archiving keeps both. Returns what was
   * taken out.
   */
  supersede(newer: PendingOp): { op: PendingOpSpec; messageIds: MessageRowId[] }[] {
    const ids = new Set(newer.messageIds);
    const gmail = this.q.get<{ provider: string }>("SELECT provider FROM accounts WHERE id = ?", newer.accountId)?.provider === "gmail";
    const wipes = newer.kind === "trash" || newer.kind === "spam";
    const labels = (p: PendingOp) => p.kind === "move_folder" && this.q.get<{ role: string | null }>("SELECT role FROM folders WHERE id = ?", Number(p.arg))?.role === null;
    return this.listPendingOps(newer.accountId).filter((p) => p.id < newer.id && (isMove(newer) ? isMove(p) : p.kind === newer.kind) && !(gmail && !wipes && labels(p))).flatMap((p) => {
      const gone = p.messageIds.filter((id) => ids.has(id));
      if (gone.length === 0) return [];
      const left = p.messageIds.filter((id) => !ids.has(id));
      if (left.length) this.narrowPendingOp(p.id, left);
      else this.removePendingOp(p.id);
      return [{ op: { kind: p.kind, ...(p.arg === null ? {} : { arg: p.arg }) }, messageIds: gone }];
    });
  }

  pendingGuards(): PendingGuards {
    const moved = new Set<number>();
    const seen = new Set<number>();
    const flagged = new Set<number>();
    for (const r of this.q.all<{ kind: string; message_ids: string }>("SELECT kind, message_ids FROM pending_ops")) {
      const target = r.kind === "seen" ? seen : r.kind === "flagged" ? flagged : MOVES.has(r.kind) ? moved : null;
      if (target) for (const id of parseJson<number[]>(r.message_ids, [])) target.add(id);
    }
    return { moved, seen, flagged };
  }

  /**
   * An operation the server never took: shows the messages where the server has them again. Flags and Gmail labels are not
   * known here, so the next sync of the folder reads them all again. Returns the affected threads.
   */
  settle(kind: PendingKind, messageIds: MessageRowId[]): ThreadId[] {
    const threads = new Set<ThreadId>();
    for (const id of messageIds) {
      const m = this.q.get<{ thread_id: number; folder_id: FolderId; provider: string }>(
        "SELECT m.thread_id, m.folder_id, a.provider FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ?", id);
      if (!m) continue;
      this.q.run("UPDATE folders SET highest_modseq = NULL WHERE id = ?", m.folder_id);
      if (m.provider !== "gmail" && MOVES.has(kind)) {
        this.q.run("DELETE FROM message_folders WHERE message_id = ?", id);
        this.q.run("INSERT INTO message_folders (message_id, folder_id) VALUES (?,?)", id, m.folder_id);
      }
      threads.add(m.thread_id);
    }
    recomputeThreads(this.q, threads);
    return [...threads];
  }

  addDraftDelete(accountId: AccountId, copy: DraftCopy, now: number = Date.now()): number {
    return this.q.run("INSERT INTO pending_ops (account_id, kind, arg, message_ids, created_at) VALUES (?,'delete_draft',?,'[]',?)",
      accountId, JSON.stringify(copy), now).lastInsertRowid;
  }

  listDraftDeletes(accountId: AccountId): PendingDraftDelete[] {
    return this.q.all<Row>("SELECT * FROM pending_ops WHERE kind = 'delete_draft' AND account_id = ? ORDER BY id", accountId).map((r) => ({
      id: r.id, accountId: r.account_id, copy: parseJson<DraftCopy>(r.arg, { messageId: null, path: null, uid: null }), createdAt: r.created_at,
    }));
  }

  /** Thread actions waiting for the server. Deleted drafts are listed by listDraftDeletes. */
  listPendingOps(accountId?: AccountId): PendingOp[] {
    const rows = accountId
      ? this.q.all<Row>("SELECT * FROM pending_ops WHERE kind <> 'delete_draft' AND account_id = ? ORDER BY id", accountId)
      : this.q.all<Row>("SELECT * FROM pending_ops WHERE kind <> 'delete_draft' ORDER BY id");
    return rows.map(toOp);
  }
}
