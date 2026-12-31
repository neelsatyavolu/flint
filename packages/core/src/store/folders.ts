import { FlintError, type AccountId, type Folder, type FolderId, type MailboxRole } from "../types";
import { rowToFolder, type FolderRow } from "./mappers";
import { deleteMessages } from "./rollup";
import type { Sql } from "./sql";
import type { FolderSyncState } from "./types";

export type FolderInput = { path: string; name?: string; delimiter?: string | null; role?: MailboxRole | null; specialUse?: string | null };
export type FolderMeta = Omit<Folder, "unread" | "total">;

const DEFAULT_PATHS: Partial<Record<MailboxRole, string>> = { archive: "Archive", trash: "Trash", spam: "Junk", sent: "Sent", drafts: "Drafts", inbox: "INBOX" };

function baseName(path: string, delimiter: string | null | undefined): string {
  const d = delimiter || "/";
  return path.split(d).pop() || path;
}

function rowToMeta(r: FolderRow): FolderMeta {
  return { id: r.id, accountId: r.account_id, path: r.path, name: r.name, role: (r.role as MailboxRole | null) ?? null };
}

export class FoldersRepo {
  constructor(protected q: Sql) {}

  #upsertRaw(accountId: AccountId, input: FolderInput): FolderRow {
    this.q.run(
      `INSERT INTO folders (account_id, path, name, delimiter, role, special_use) VALUES (?,?,?,?,?,?)
       ON CONFLICT (account_id, path) DO UPDATE SET
         name = excluded.name,
         delimiter = COALESCE(excluded.delimiter, folders.delimiter),
         role = COALESCE(excluded.role, folders.role),
         special_use = COALESCE(excluded.special_use, folders.special_use)`,
      accountId, input.path, input.name ?? baseName(input.path, input.delimiter), input.delimiter ?? null, input.role ?? null, input.specialUse ?? null,
    );
    return this.q.get<FolderRow>("SELECT id, account_id, path, name, role FROM folders WHERE account_id = ? AND path = ?", accountId, input.path)!;
  }

  #withCounts(row: FolderRow | undefined): Folder | null {
    if (!row) return null;
    const counts = this.q.get<{ unread: number | null; total: number }>(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN m.seen = 0 AND m.draft = 0 THEN 1 ELSE 0 END) AS unread
       FROM message_folders mf JOIN messages m ON m.id = mf.message_id WHERE mf.folder_id = ?`,
      row.id,
    );
    return rowToFolder({ ...row, unread: counts?.unread ?? 0, total: counts?.total ?? 0 });
  }

  /** Creates or updates a folder by (account, path). A null role never clears an existing role. */
  upsertFolder(accountId: AccountId, input: FolderInput): Folder {
    return this.#withCounts(this.#upsertRaw(accountId, input))!;
  }

  /** Lightweight upsert returning only folder metadata without counting messages. */
  upsertFolderMeta(accountId: AccountId, input: FolderInput): FolderMeta {
    return rowToMeta(this.#upsertRaw(accountId, input));
  }

  getFolderMeta(id: FolderId): FolderMeta | null {
    const r = this.q.get<FolderRow>("SELECT id, account_id, path, name, role FROM folders WHERE id = ?", id);
    return r ? rowToMeta(r) : null;
  }

  requireFolderMeta(id: FolderId): FolderMeta {
    const f = this.getFolderMeta(id);
    if (!f) throw new FlintError("not_found", "That folder no longer exists.");
    return f;
  }

  getFolderMetaByRole(accountId: AccountId, role: MailboxRole): FolderMeta | null {
    const r = this.q.get<FolderRow>("SELECT id, account_id, path, name, role FROM folders WHERE account_id = ? AND role = ? ORDER BY id LIMIT 1", accountId, role);
    return r ? rowToMeta(r) : null;
  }

  ensureFolderMetaByRole(accountId: AccountId, role: MailboxRole): FolderMeta {
    const found = this.getFolderMetaByRole(accountId, role);
    if (found) return found;
    const path = DEFAULT_PATHS[role];
    if (!path) throw new FlintError("not_found", `This account has no ${role} folder yet.`);
    return this.upsertFolderMeta(accountId, { path, role });
  }

  getFolder(id: FolderId): Folder | null {
    return this.#withCounts(this.q.get<FolderRow>("SELECT id, account_id, path, name, role FROM folders WHERE id = ?", id));
  }

  requireFolder(id: FolderId): Folder {
    const f = this.getFolder(id);
    if (!f) throw new FlintError("not_found", "That folder no longer exists.");
    return f;
  }

  getFolderByPath(accountId: AccountId, path: string): Folder | null {
    return this.#withCounts(this.q.get<FolderRow>("SELECT id, account_id, path, name, role FROM folders WHERE account_id = ? AND path = ?", accountId, path));
  }

  getFolderByRole(accountId: AccountId, role: MailboxRole): Folder | null {
    return this.#withCounts(this.q.get<FolderRow>("SELECT id, account_id, path, name, role FROM folders WHERE account_id = ? AND role = ? ORDER BY id LIMIT 1", accountId, role));
  }

  /** Returns the folder for a role, creating a local row (default path) when the server has none yet. */
  ensureFolderByRole(accountId: AccountId, role: MailboxRole): Folder {
    const found = this.getFolderByRole(accountId, role);
    if (found) return found;
    const path = DEFAULT_PATHS[role];
    if (!path) throw new FlintError("not_found", `This account has no ${role} folder yet.`);
    return this.upsertFolder(accountId, { path, role });
  }

  /** Points a send-only account's Sent folder at the server's, keeping the copies already in it. */
  adoptSentFolder(accountId: AccountId, server: FolderInput): Folder {
    const local = this.getFolderMetaByRole(accountId, "sent");
    if (local && local.path !== server.path) this.q.run("UPDATE folders SET path = ? WHERE id = ?", server.path, local.id);
    return this.upsertFolder(accountId, { ...server, role: "sent" });
  }

  /** Folders with unread (unseen non-draft messages) and total message counts. Gmail counts come from labels via message_folders. */
  listFolders(accountId: AccountId): Folder[] {
    return this.q.all<FolderRow>(
      `SELECT f.id, f.account_id, f.path, f.name, f.role, COALESCE(c.unread, 0) AS unread, COALESCE(c.total, 0) AS total
       FROM folders f
       LEFT JOIN (
         SELECT mf.folder_id,
                COUNT(*) AS total,
                SUM(CASE WHEN m.seen = 0 AND m.draft = 0 THEN 1 ELSE 0 END) AS unread
         FROM message_folders mf
         JOIN messages m ON m.id = mf.message_id
         WHERE mf.folder_id IN (SELECT id FROM folders WHERE account_id = ?)
         GROUP BY mf.folder_id
       ) c ON c.folder_id = f.id
       WHERE f.account_id = ?
       ORDER BY f.name COLLATE NOCASE`,
      accountId, accountId,
    ).map(rowToFolder);
  }

  /** Every account's folders with unread and total counts in a single aggregated scan. */
  listAllFolders(): Folder[] {
    return this.q.all<FolderRow>(
      `SELECT f.id, f.account_id, f.path, f.name, f.role, COALESCE(c.unread, 0) AS unread, COALESCE(c.total, 0) AS total
       FROM folders f
       LEFT JOIN (
         SELECT mf.folder_id,
                COUNT(*) AS total,
                SUM(CASE WHEN m.seen = 0 AND m.draft = 0 THEN 1 ELSE 0 END) AS unread
         FROM message_folders mf
         JOIN messages m ON m.id = mf.message_id
         GROUP BY mf.folder_id
       ) c ON c.folder_id = f.id
       ORDER BY f.name COLLATE NOCASE`,
    ).map(rowToFolder);
  }

  getFolderSyncState(folderId: FolderId): FolderSyncState {
    const r = this.q.get<{ uid_validity: number | null; uid_next: number | null; highest_modseq: string | null; synced_min_uid: number | null; last_sync_at: number | null }>(
      "SELECT uid_validity, uid_next, highest_modseq, synced_min_uid, last_sync_at FROM folders WHERE id = ?", folderId,
    );
    if (!r) throw new FlintError("not_found", "That folder no longer exists.");
    return { uidValidity: r.uid_validity, uidNext: r.uid_next, highestModseq: r.highest_modseq, syncedMinUid: r.synced_min_uid, lastSyncAt: r.last_sync_at };
  }

  setFolderSyncState(folderId: FolderId, patch: Partial<FolderSyncState>): void {
    const map: [keyof FolderSyncState, string][] = [
      ["uidValidity", "uid_validity"], ["uidNext", "uid_next"], ["highestModseq", "highest_modseq"],
      ["syncedMinUid", "synced_min_uid"], ["lastSyncAt", "last_sync_at"],
    ];
    const sets: string[] = [];
    const params: (number | string | null)[] = [];
    for (const [key, column] of map) {
      if (patch[key] === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(patch[key] as number | string | null);
    }
    if (sets.length) this.q.run(`UPDATE folders SET ${sets.join(", ")} WHERE id = ?`, ...params, folderId);
  }

  /**
   * UIDVALIDITY changed: drop every message whose UID lives in this folder and clear the sync window. Returns affected thread ids.
   * Copies that only this computer has (UIDs below zero) stay: no server can send them again.
   */
  resetFolder(folderId: FolderId): number[] {
    const ids = this.q.all<{ id: number }>("SELECT id FROM messages WHERE folder_id = ? AND uid > 0", folderId).map((r) => r.id);
    const threads = deleteMessages(this.q, ids);
    this.q.run("UPDATE folders SET uid_validity = NULL, uid_next = NULL, highest_modseq = NULL, synced_min_uid = NULL, last_sync_at = NULL WHERE id = ?", folderId);
    // The server numbers this folder's mail afresh, so a draft's old UID may be somebody else's now. Its Message-ID still finds it.
    this.q.run("UPDATE drafts SET server_uid = NULL WHERE account_id = (SELECT account_id FROM folders WHERE id = ? AND role = 'drafts')", folderId);
    return threads;
  }
}
