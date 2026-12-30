// The durable outbox. Ported from store/pendingOps.ts.

import FlintModel
import Foundation
import GRDB

extension PendingKind {
    /// Changes which folders a message is in.
    var isMove: Bool { self != .seen && self != .flagged }
}

extension GRDBStore: PendingOpsRepository {
    public func addPendingOp(accountId: AccountID, _ op: PendingOpSpec, messageIds: [MessageRowID], now: EpochMs) async throws -> Int {
        let arg: String? = switch op.arg {
        case .flag(let b): b ? "true" : "false"
        case .folder(let id): String(id)
        case nil: nil
        }
        let ids = JSONColumn.encode(messageIds)
        return try await write { db in
            try db.insert(
                "INSERT INTO pending_ops (account_id, kind, arg, message_ids, created_at) VALUES (?,?,?,?,?)",
                accountId, op.kind.rawValue, arg, ids, now)
        }
    }

    public func removePendingOp(_ id: Int) async throws {
        try await write { db in try db.run("DELETE FROM pending_ops WHERE id = ?", id) }
    }

    /// Records a failed replay and returns the attempts so far.
    public func bumpPendingOp(_ id: Int, error: String) async throws -> Int {
        let message = String(error.prefix(300))
        return try await write { db in
            try db.run("UPDATE pending_ops SET attempts = attempts + 1, last_error = ? WHERE id = ?", message, id)
            return try Int.fetchOne(db, sql: "SELECT attempts FROM pending_ops WHERE id = ?", arguments: [id]) ?? 0
        }
    }

    private static func op(_ r: Row) -> PendingOp? {
        guard let kind = PendingKind(rawValue: r["kind"]) else { return nil }
        let arg: PendingOpSpec.Arg? = switch JSONColumn.decode(r["arg"], fallback: JSONValue.null) {
        case .bool(let b): .flag(b)
        case .number(let n): .folder(Int(n))
        default: nil
        }
        return PendingOp(
            id: r["id"], accountId: r["account_id"], spec: PendingOpSpec(kind: kind, arg: arg),
            messageIds: JSONColumn.decode(r["message_ids"], fallback: [Int]()), createdAt: r["created_at"], attempts: r["attempts"])
    }

    public func listPendingOps() async throws -> [PendingOp] {
        try await read { db in try db.all("SELECT * FROM pending_ops ORDER BY id").compactMap(Self.op) }
    }

    public func pendingOp(_ id: Int) async throws -> PendingOp? {
        try await read { db in try db.first("SELECT * FROM pending_ops WHERE id = ?", id).flatMap(Self.op) }
    }

    private static func narrow(_ db: Database, _ id: Int, _ messageIds: [MessageRowID]) throws {
        try db.run(
            """
            UPDATE pending_ops SET message_ids = (SELECT json_group_array(value) FROM json_each(message_ids) WHERE value IN (SELECT value FROM json_each(?)))
            WHERE id = ?
            """, JSONColumn.encode(messageIds), id)
    }

    public func narrowPendingOp(_ id: Int, messageIds: [MessageRowID]) async throws {
        try await write { db in try Self.narrow(db, id, messageIds) }
    }

    public func supersede(_ newer: PendingOp) async throws -> [SupersededOp] {
        try await write { db in
            let ids = Set(newer.messageIds)
            let gmail = try String.fetchOne(db, sql: "SELECT provider FROM accounts WHERE id = ?", arguments: [newer.accountId]) == MailProvider.gmail.rawValue
            let wipes = newer.spec.kind == .trash || newer.spec.kind == .spam
            var out: [SupersededOp] = []
            for old in try db.all("SELECT * FROM pending_ops WHERE account_id = ? AND id < ? ORDER BY id", newer.accountId, newer.id).compactMap(Self.op) {
                guard newer.spec.kind.isMove ? old.spec.kind.isMove : old.spec.kind == newer.spec.kind else { continue }
                if gmail, !wipes, old.spec.kind == .moveFolder, case .folder(let folder) = old.spec.arg,
                   let target = try db.first("SELECT role FROM folders WHERE id = ?", folder), (target["role"] as String?) == nil { continue }
                let gone = old.messageIds.filter(ids.contains)
                if gone.isEmpty { continue }
                let left = old.messageIds.filter { !ids.contains($0) }
                if left.isEmpty { try db.run("DELETE FROM pending_ops WHERE id = ?", old.id) } else { try Self.narrow(db, old.id, left) }
                out.append(SupersededOp(spec: old.spec, messageIds: gone))
            }
            return out
        }
    }

    /// Flags and Gmail labels are not known here, so the next sync of the folder reads them all again.
    public func settle(_ kind: PendingKind, _ messageIds: [MessageRowID]) async throws -> [ThreadID] {
        try await write { db in
            var threads = Set<ThreadID>()
            for id in messageIds {
                guard let m = try db.first("SELECT m.thread_id, m.folder_id, a.provider FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ?", id) else { continue }
                let folderId: Int = m["folder_id"]
                try db.run("UPDATE folders SET highest_modseq = NULL WHERE id = ?", folderId)
                if kind.isMove, (m["provider"] as String) != MailProvider.gmail.rawValue {
                    try db.run("DELETE FROM message_folders WHERE message_id = ?", id)
                    try db.run("INSERT INTO message_folders (message_id, folder_id) VALUES (?,?)", id, folderId)
                }
                threads.insert(m["thread_id"])
            }
            try Rollup.recomputeThreads(db, threads.sorted())
            return threads.sorted()
        }
    }

    public func addDraftDelete(accountId: AccountID, _ copy: DraftCopy, now: EpochMs) async throws -> Int {
        let arg = JSONColumn.encode(copy)
        return try await write { db in
            try db.insert("INSERT INTO pending_ops (account_id, kind, arg, message_ids, created_at) VALUES (?,'delete_draft',?,'[]',?)", accountId, arg, now)
        }
    }

    public func listDraftDeletes(accountId: AccountID) async throws -> [PendingDraftDelete] {
        try await read { db in
            try db.all("SELECT id, arg FROM pending_ops WHERE kind = 'delete_draft' AND account_id = ? ORDER BY id", accountId).map { r in
                PendingDraftDelete(id: r["id"], copy: JSONColumn.decode(r["arg"], fallback: DraftCopy(messageId: nil, path: nil, uid: nil)))
            }
        }
    }
}

/// What waiting operations have already changed locally, so a sync that still sees the old state leaves it alone.
struct PendingGuards {
    var moved = Set<MessageRowID>()
    var seen = Set<MessageRowID>()
    var flagged = Set<MessageRowID>()

    init(_ db: Database) throws {
        for r in try db.all("SELECT kind, message_ids FROM pending_ops") {
            guard let kind = PendingKind(rawValue: r["kind"]) else { continue }
            let ids = JSONColumn.decode(r["message_ids"], fallback: [Int]())
            switch kind {
            case .seen: seen.formUnion(ids)
            case .flagged: flagged.formUnion(ids)
            case .archive, .trash, .spam, .unspam, .moveInbox, .moveFolder: moved.formUnion(ids)
            }
        }
    }
}
